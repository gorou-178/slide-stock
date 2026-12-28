import { beforeAll, expect, it, vi, afterEach } from "vitest";
import { env } from "cloudflare:test";
import { SignJWT, exportJWK, generateKeyPair, calculateJwkThumbprint } from "jose";
import { applyMigrations } from "../../test/helpers";
import { resolveClient, verifyAssertion, verifySession, digest } from "./identity";

beforeAll(applyMigrations);
afterEach(() => vi.unstubAllGlobals());

const client = "https://agent.example/app.json";
const issuer = "https://stock.example";
const metadata = {
  client_id: client, client_name: "Agent", jwks_uri: "https://agent.example/keys",
  redirect_uris: ["https://agent.example/callback"], token_endpoint_auth_method: "private_key_jwt",
};

it("uses a supported request mode and refuses metadata redirects", async () => {
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    const request = new Request(url, init);
    return Response.redirect(request.url + "/other");
  });
  vi.stubGlobal("fetch", fetch);
  await expect(resolveClient(client)).rejects.toThrow("Invalid agent identity");
  expect(fetch).toHaveBeenCalledExactlyOnceWith(client, expect.objectContaining({ redirect: "manual" }));
});

it.each(["jwks_uri", "redirect_uris", "client_id"])("rejects unrelated %s", async field => {
  const other = "https://other.example/app";
  vi.stubGlobal("fetch", async () => Response.json({ ...metadata, [field]: field === "redirect_uris" ? [other] : other }));
  await expect(resolveClient(client)).rejects.toThrow();
});

it.each(["ES256", "PS384"])("authenticates %s and checks the delegated request", async alg => {
  const root = await generateKeyPair(alg);
  const key = { ...await exportJWK(root.publicKey), kid: "root", alg };
  vi.stubGlobal("fetch", async (url: string) => Response.json(String(url) === client ? metadata : { keys: [key] }));
  const info = await resolveClient(client);
  const now = Math.floor(Date.now() / 1000);
  const sign = (aud = issuer, ttl = 300) => new SignJWT().setProtectedHeader({ alg, kid: key.kid })
    .setIssuer(client).setSubject(client).setAudience(aud).setIssuedAt(now)
    .setExpirationTime(now + ttl).setJti(crypto.randomUUID()).sign(root.privateKey);
  const assertion = await sign();
  await verifyAssertion(env.DB, info, issuer, assertion);
  await expect(verifyAssertion(env.DB, info, issuer, assertion)).rejects.toThrow();
  await expect(verifyAssertion(env.DB, info, issuer, await sign(issuer + "/oauth/token"))).rejects.toThrow();
  await expect(verifyAssertion(env.DB, info, issuer, await sign(issuer, 301))).rejects.toThrow();

  const session = await generateKeyPair("ES256");
  const jwk = await exportJWK(session.publicKey);
  const delegation = await new SignJWT({ cnf: { jwk } })
    .setProtectedHeader({ alg, kid: key.kid, typ: "poppy-delegation+jwt" })
    .setIssuer(client).setIssuedAt(now).setExpirationTime(now + 600).setJti(crypto.randomUUID()).sign(root.privateKey);
  const htu = issuer + "/api/agent/stocks";
  const token = crypto.randomUUID();
  const jwt = await new SignJWT({ htu, htm: "GET", sid: "a-b", ath: await digest(token) })
    .setProtectedHeader({ alg: "ES256", typ: "poppy-session+jwt", kid: await calculateJwkThumbprint(jwk), poppy_dlg: delegation })
    .setIssuer(client).setAudience(issuer).setSubject("anonymous").setIssuedAt(now).setJti(crypto.randomUUID()).sign(session.privateKey);
  const request = (method: string) => new Request(htu + "?limit=1", { method, headers: { "Poppy-Session": jwt } });
  await verifySession(request("GET"), client, token);
  await expect(verifySession(request("POST"), client, token)).rejects.toThrow();
  await expect(verifySession(request("GET"), client, crypto.randomUUID())).rejects.toThrow();
});
