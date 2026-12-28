import {
  base64url, calculateJwkThumbprint, createLocalJWKSet, decodeProtectedHeader,
  importJWK, jwtVerify, type JWK, type JWTPayload,
} from "jose";

export const algorithms = ["ES256", "PS384"];

function check(value: unknown): asserts value {
  if (!value) throw new Error("Invalid agent identity");
}

export async function digest(value: string) {
  return base64url.encode(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))));
}

function publicUrl(value: unknown) {
  check(typeof value === "string" && value.length <= 2048);
  const url = new URL(value);
  check(url.protocol === "https:" && !url.username && !url.password && !url.hash);
  check(/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(url.hostname) && !url.hostname.endsWith(".localhost"));
  return url;
}

type MetadataStage = "metadata_policy" | "metadata_fetch" | `metadata_http_${number}` | "metadata_body" | "metadata_validation";
type ReportStage = (stage: MetadataStage) => void;

async function documentAt(url: URL, report?: ReportStage) {
  report?.("metadata_policy");
  check(Cloudflare.compatibilityFlags.global_fetch_strictly_public);
  report?.("metadata_fetch");
  const response = await fetch(url.href, {
    redirect: "manual", signal: AbortSignal.timeout(5000), headers: { Accept: "application/json" },
  });
  report?.(response.ok ? "metadata_body" : `metadata_http_${response.status}`);
  check(response.ok && response.body);
  const reader = response.body.getReader();
  const bytes = new Uint8Array(65536);
  let offset = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (offset + value.length > bytes.length) {
      await reader.cancel();
      throw new Error("Agent document too large");
    }
    bytes.set(value, offset);
    offset += value.length;
  }
  return JSON.parse(new TextDecoder().decode(bytes.subarray(0, offset))) as Record<string, unknown>;
}

export async function resolveClient(clientId: string, report?: ReportStage) {
  const url = publicUrl(clientId);
  check(url.pathname !== "/" && !url.search);
  const data = await documentAt(url, report);
  report?.("metadata_validation");
  check(data.client_id === clientId && data.token_endpoint_auth_method === "private_key_jwt");
  const keys = publicUrl(data.jwks_uri);
  check(keys.host === url.host);
  const redirects = data.redirect_uris;
  check(Array.isArray(redirects) && redirects.length);
  const redirectUris = redirects.map((uri: unknown) => {
    check(typeof uri === "string");
    const target = new URL(uri);
    const local = target.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(target.hostname);
    check(!target.hash && !target.username && !target.password && (local || publicUrl(uri).host === url.host));
    return uri;
  });
  const clientName = typeof data.client_name === "string" ? data.client_name.slice(0, 120) : url.hostname;
  return { clientId, clientName, redirectUris, keys };
}

type Client = Awaited<ReturnType<typeof resolveClient>>;

async function keySet(client: Client) {
  const { keys } = await documentAt(client.keys);
  check(Array.isArray(keys) && keys.length && keys.every(key => key && typeof key === "object" &&
    !["d", "p", "q", "dp", "dq", "qi", "oth", "k"].some(field => field in key)));
  return createLocalJWKSet({ keys });
}

function checkLifetime(payload: JWTPayload, seconds: number) {
  const { iat, exp, jti } = payload;
  check(typeof jti === "string" && jti && iat && exp && Number.isInteger(iat) && Number.isInteger(exp));
  check(iat <= Math.floor(Date.now() / 1000) && exp > iat && exp - iat <= seconds);
  return { jti, exp };
}

export async function verifyAssertion(db: D1Database, client: Client, issuer: string, jwt: string) {
  const { payload, protectedHeader } = await jwtVerify(jwt, await keySet(client), {
    algorithms, issuer: client.clientId, subject: client.clientId, audience: issuer,
  });
  check(payload.aud === issuer && (!protectedHeader.typ || ["jwt", "client-authentication+jwt", "application/client-authentication+jwt"].includes(protectedHeader.typ.toLowerCase())));
  const { jti, exp } = checkLifetime(payload, 300);
  const hash = await digest(JSON.stringify([client.clientId, jti]));
  const [, insert] = await db.batch([
    db.prepare("DELETE FROM agent_assertions WHERE expires <= unixepoch()"),
    db.prepare("INSERT OR IGNORE INTO agent_assertions VALUES (?, ?)").bind(hash, exp),
  ]);
  check(insert.meta.changes === 1);
}

export async function verifySession(request: Request, clientId: string, token: string) {
  const jwt = request.headers.get("Poppy-Session");
  check(jwt && jwt.length <= 16384);
  const header = decodeProtectedHeader(jwt);
  check(typeof header.poppy_dlg === "string");
  const client = await resolveClient(clientId);
  const delegation = await jwtVerify(header.poppy_dlg, await keySet(client), {
    algorithms, issuer: clientId, typ: "poppy-delegation+jwt",
  });
  check(delegation.protectedHeader.kid);
  checkLifetime(delegation.payload, 86400);
  const jwk = (delegation.payload.cnf as { jwk?: JWK })?.jwk;
  check(jwk && jwk.kty === "EC" && jwk.crv === "P-256" && !("d" in jwk));
  check(header.kid === await calculateJwkThumbprint(jwk));
  const url = new URL(request.url);
  const { payload } = await jwtVerify(jwt, await importJWK(jwk, "ES256"), {
    algorithms: ["ES256"], issuer: clientId, audience: url.origin, typ: "poppy-session+jwt", maxTokenAge: 60,
  });
  check(payload.aud === url.origin && payload.htm === request.method && payload.htu === url.origin + url.pathname);
  check(payload.ath === await digest(token) && typeof payload.sid === "string" && /^[A-Za-z0-9_-]+$/.test(payload.sid));
  check(typeof payload.sub === "string" && payload.sub && typeof payload.jti === "string" && payload.jti);
  check(payload.agent_id === undefined || (typeof payload.agent_id === "string" && payload.agent_id));
}
