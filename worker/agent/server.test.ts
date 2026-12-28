import { beforeAll, it, expect, vi, afterEach } from "vitest";
import { env, createExecutionContext } from "cloudflare:test";
import { generateKeyPair, exportJWK, SignJWT } from "jose";
import { applyMigrationsAndSeed, TEST_USERS } from "../../test/helpers";
import { createSessionCookie } from "../handlers/auth";
import { digest } from "./identity";
import { checkLimit } from "../limiter";
import { handleAgent } from "./server";

beforeAll(applyMigrationsAndSeed);
afterEach(() => vi.unstubAllGlobals());
const issuer = "https://stock.example";
const client = "https://agent.example/app";
const redirect = "https://agent.example/callback";
const secret = crypto.randomUUID();
const call = (path: string, options?: RequestInit, muse?: string) => handleAgent(new Request(issuer + path, options), {
  AGENT_LIMITER: { fetch: request => checkLimit(request, env) },
  MUSE_REDIRECT_URI: muse, DB: env.DB, OAUTH_KV: env.OAUTH_KV, SESSION_SECRET: secret, CALLBACK_URL: issuer + "/api/auth/callback",
}, createExecutionContext());

it("advertises the issuer, scopes and signing algorithms", async () => {
  const metadata = await call("/.well-known/oauth-authorization-server");
  expect(await metadata.json()).toMatchObject({
    issuer, protected_resources: [issuer], token_endpoint_auth_methods_supported: ["private_key_jwt"],
    token_endpoint_auth_signing_alg_values_supported: ["ES256", "PS384"],
  });
  expect(await (await call("/.well-known/oauth-protected-resource")).json()).toMatchObject({ resource: issuer, authorization_servers: [issuer] });
  expect(await (await call("/.well-known/poppy.json")).json()).toMatchObject({ protocol_version: "1.0", organization: { domain: "stock.example" } });
  const spec = await (await call("/openapi.json")).json<{ paths: Record<string, Record<string, { responses: object }>> }>();
  for (const method of ["get", "post"]) {
    expect(spec.paths["/api/agent/stocks"][method].responses).toMatchObject({
      429: { headers: { "Retry-After": { schema: { type: "integer" } } } },
    });
  }
  expect((await call("/authorize")).headers.get("location")).toContain("/api/auth/login");
  expect((await call("/api/agent/stocks")).status).toBe(401);
});

it("identifies authorization entry failures before login without echoing the URL", async () => {
  const wrongOrigin = await handleAgent(new Request("https://other.example/authorize?state=private"), {
    AGENT_LIMITER: { fetch: request => checkLimit(request, env) },
    DB: env.DB, OAUTH_KV: env.OAUTH_KV, SESSION_SECRET: secret, CALLBACK_URL: issuer + "/api/auth/callback",
  }, createExecutionContext());
  expect(wrongOrigin.status).toBe(400);
  expect(await wrongOrigin.json()).toEqual({ error: "invalid_request", error_description: "authorization_origin" });
  const wrongMethod = await call("/authorize", { method: "PUT" });
  expect(wrongMethod.status).toBe(405);
  expect(await wrongMethod.json()).toEqual({ error: "invalid_request", error_description: "authorization_method" });
  expect(await (await call("/oauth/token")).json()).toEqual({ error: "invalid_request" });
});

it("distinguishes Poppy metadata failures without exposing request or response data", async () => {
  const cookie = "__Host-session=" + await createSessionCookie(TEST_USERS[0].id, secret, 600);
  const params = new URLSearchParams({
    client_id: client, redirect_uri: redirect, scope: "stocks:read stocks:write", response_type: "code",
    state: "a".repeat(128), prompt: "consent", code_challenge: await digest(crypto.randomUUID()), code_challenge_method: "S256",
  });
  const show = () => call("/authorize?" + params, { headers: { cookie } });
  const metadata = { client_id: client, redirect_uris: [redirect], jwks_uri: client + "/keys", token_endpoint_auth_method: "private_key_jwt" };
  vi.stubGlobal("fetch", async () => new Response("private upstream body", { status: 403 }));
  expect(await (await show()).json()).toEqual({ error: "invalid_request", error_description: "metadata_http_403" });
  vi.stubGlobal("fetch", async () => { throw new Error("private network details"); });
  expect(await (await show()).json()).toEqual({ error: "invalid_request", error_description: "metadata_fetch" });
  vi.stubGlobal("fetch", async () => Response.json(metadata));
  expect((await show()).status).toBe(200);
  params.set("redirect_uri", redirect + "/other");
  expect(await (await show()).json()).toEqual({ error: "invalid_request", error_description: "authorization_parameters" });
});

it("only accepts the configured public client and enforces PKCE", async () => {
  const cookie = "__Host-session=" + await createSessionCookie(TEST_USERS[0].id, secret, 600);
  const verifier = await digest(crypto.randomUUID());
  const params = new URLSearchParams({
    client_id: "muse", redirect_uri: redirect, scope: "stocks:write", response_type: "code",
    code_challenge: await digest(verifier), code_challenge_method: "S256",
  });
  const show = (uri?: string) => call("/authorize?" + params, { headers: { cookie } }, uri);
  expect((await show()).status).toBe(400);
  expect((await show(redirect + "/wrong")).status).toBe(400);
  const page = await show(redirect);
  expect(page.status).toBe(200);
  const handle = (await page.text()).match(/name="handle" value="([^"]+)"/)![1];
  const browser = cookie + "; " + page.headers.get("set-cookie")!.split(";")[0];
  const result = await call("/authorize", {
    method: "POST", headers: { cookie: browser, origin: issuer },
    body: new URLSearchParams({ handle, decision: "allow" }),
  }, redirect);
  const code = new URL(result.headers.get("location")!).searchParams.get("code")!;
  const exchange = (client_id: string) => call("/oauth/token", {
    method: "POST", body: new URLSearchParams({ grant_type: "authorization_code", code, code_verifier: verifier, redirect_uri: redirect, client_id }),
  }, redirect);
  expect((await exchange(client)).status).toBe(401);
  const tokens = await exchange("muse");
  expect(tokens.status).toBe(200);
  const { access_token } = await tokens.json<{ access_token: string }>();
  const headers = { authorization: "Bearer " + access_token };
  expect((await call("/api/agent/stocks", { headers }, redirect)).status).toBe(403);
  const write = () => call("/api/agent/stocks", { headers, method: "POST", body: "{}" }, redirect);
  for (let i = 0; i < 10; i++) expect((await write()).status).toBe(400);
  const blocked = await write();
  expect(blocked.status).toBe(429);
  expect(await blocked.json()).toEqual({ error: "rate_limit_exceeded" });
  expect(Number(blocked.headers.get("Retry-After"))).toBeGreaterThan(0);
  expect(Number(blocked.headers.get("Retry-After"))).toBeLessThanOrEqual(60);
  params.delete("code_challenge");
  expect((await show(redirect)).status).toBe(400);
});

it("binds consent to the browser, enforces scopes and revokes access", async () => {
  const { privateKey, publicKey } = await generateKeyPair("PS384");
  const jwk = await exportJWK(publicKey);
  vi.stubGlobal("fetch", async (url: string) => Response.json(url === client ? {
    client_id: client, client_name: "<script>", redirect_uris: [redirect],
    jwks_uri: "https://agent.example/keys", token_endpoint_auth_method: "private_key_jwt",
  } : { keys: [{ ...jwk, kid: "root" }] }));
  const cookie = "__Host-session=" + await createSessionCookie(TEST_USERS[0].id, secret, 600);
  const verifier = await digest(crypto.randomUUID());
  const params = new URLSearchParams({
    client_id: client, redirect_uri: redirect, scope: "stocks:read", state: crypto.randomUUID(),
    response_type: "code", code_challenge: await digest(verifier), code_challenge_method: "S256",
  });
  const show = () => call("/authorize?" + params, { headers: { cookie } });
  const page = await show();
  expect(page.status).toBe(200);
  expect(page.headers.get("Content-Security-Policy")).toContain("form-action 'self' https://agent.example");
  const html = await page.text();
  expect(html).toContain("&lt;script&gt;");
  const handle = html.match(/name="handle" value="([^"]+)"/)![1];
  const browser = cookie + "; " + page.headers.get("set-cookie")!.split(";")[0];
  const approve = (cookies: string) => call("/authorize", {
    method: "POST", headers: { cookie: cookies, origin: issuer },
    body: new URLSearchParams({ handle, decision: "allow" }),
  });
  expect((await approve(cookie)).status).toBe(400);
  const result = await approve(browser);
  expect(result.status).toBe(303);
  const response = new URL(result.headers.get("location")!).searchParams;
  expect(response.get("iss")).toBe(issuer);
  expect(response.get("state")).toBe(params.get("state"));
  const exchange = async (fields: Record<string, string>) => {
    const assertion = await new SignJWT().setProtectedHeader({ alg: "PS384", kid: "root" })
      .setIssuer(client).setSubject(client).setAudience(issuer).setIssuedAt().setJti(crypto.randomUUID())
      .setExpirationTime("4m").sign(privateKey);
    return call("/oauth/token", { method: "POST", body: new URLSearchParams({
      client_id: client, client_assertion: assertion,
      client_assertion_type: "urn:ietf:params:oauth:client-assertion-type:jwt-bearer", ...fields,
    }) });
  };
  const tokens = await exchange({ grant_type: "authorization_code", code: response.get("code")!, code_verifier: verifier, redirect_uri: redirect });
  expect(tokens.status).toBe(200);
  const { refresh_token } = await tokens.json<{ refresh_token: string }>();
  const refreshed = await exchange({ grant_type: "refresh_token", refresh_token });
  expect(refreshed.status).toBe(200);
  const { access_token } = await refreshed.json<{ access_token: string }>();
  const headers = { authorization: "Bearer " + access_token };
  const api = "/api/agent/stocks";
  expect((await call(api, { headers })).status).toBe(200);
  expect((await call(api, { headers, method: "POST" })).status).toBe(403);
  expect((await call(api, { headers: { ...headers, "Poppy-Version": "1.0", "Poppy-Session": "invalid" } })).status).toBe(400);
  const list = await (await call("/connections", { headers: { cookie } })).text();
  expect(list).toContain('href="/connect"');
  const grant = list.match(/name="grant" value="([^"]+)"/)![1];
  const revoke = (origin: string) => call("/connections", { method: "POST", headers: { cookie, origin }, body: new URLSearchParams({ grant }) });
  expect((await revoke("https://other.example")).status).toBe(403);
  expect((await revoke(issuer)).status).toBe(303);
  expect((await call(api, { headers })).status).toBe(401);
});
