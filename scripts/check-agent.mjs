import assert from "node:assert/strict";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { Miniflare } from "miniflare";

const root = "dist/_worker.js/";
const modules = ["index.js", ...readdirSync(root, { recursive: true }).filter(f => f.endsWith(".mjs"))]
  .map(file => ({ type: "ESModule", path: root + file }));
const origin = "https://stock.example";
const redirect = "https://agent.example/callback";
const secret = randomUUID();
const limiter = JSON.parse(readFileSync("worker/limiter/wrangler.json", "utf8"));
assert.equal(limiter.workers_dev, false);
assert.equal(limiter.preview_urls, false);
assert.equal(new Set(limiter.ratelimits.map(binding => binding.namespace_id)).size, 2);
assert.ok(limiter.ratelimits.every(binding => binding.simple.period === 60));
const pages = {
  name: "slide-stock",
  serviceBindings: { AGENT_LIMITER: limiter.name },
  modules,
  compatibilityDate: "2025-02-14",
  compatibilityFlags: ["nodejs_compat", "global_fetch_strictly_public"],
  kvNamespaces: ["OAUTH_KV"],
  d1Databases: ["DB"],
  bindings: { CALLBACK_URL: origin + "/api/auth/callback", MUSE_REDIRECT_URI: redirect, SESSION_SECRET: secret },
  outboundService: () => Response.json({
    title: "Example", author_name: "Example", thumbnail_url: "https://speakerdeck.com/example.png",
    html: '<iframe src="https://speakerdeck.com/player/abcdef123456"></iframe>',
  }),
};
const worker = new Miniflare({
  workers: [pages, {
    name: limiter.name,
    compatibilityDate: limiter.compatibility_date,
    modules: true,
    scriptPath: "worker/limiter/.context/limiter/index.js",
    ratelimits: Object.fromEntries(limiter.ratelimits.map(({ name, simple }) => [name, { simple }])),
  }],
});

async function call(path, status, options = {}) {
  const res = await worker.dispatchFetch(origin + path, { redirect: "manual", ...options });
  assert.equal(res.status, status, path.split("?")[0] + " returned " + res.status);
  return res;
}

try {
  const db = await worker.getD1Database("DB");
  for (const file of readdirSync("migrations").filter(f => f.endsWith(".sql")).sort()) {
    const sql = readFileSync("migrations/" + file, "utf8").replace(/--.*$/gm, "");
    await db.batch(sql.split(";").filter(s => s.trim()).map(s => db.prepare(s)));
  }
  assert.equal(await db.prepare("SELECT name FROM sqlite_master WHERE name = 'agent_rate_limits'").first(), null);
  await db.prepare("INSERT INTO users VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)")
    .bind("user", "sub", "user@example.org", "Example").run();
  for (const path of ["/.well-known/poppy.json", "/.well-known/oauth-authorization-server",
    "/.well-known/oauth-protected-resource", "/openapi.json", "/api/health"]) {
    await (await call(path, 200)).json();
  }
  await call("/api/auth/logout", 403, { method: "POST" });
  await call("/oauth/token", 401, { method: "POST" });
  const payload = btoa(JSON.stringify({ uid: "user", exp: Math.floor(Date.now() / 1000) + 300 }));
  const cookie = "__Host-session=" + payload + "." + createHmac("sha256", secret).update(payload).digest("base64");
  const verifier = createHash("sha256").update(randomUUID()).digest("base64url");
  const params = new URLSearchParams({
    client_id: "muse", redirect_uri: redirect, scope: "stocks:read stocks:write", response_type: "code",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256",
  });
  const page = await call("/authorize?" + params, 200, { headers: { cookie } });
  const browser = cookie + "; " + page.headers.get("set-cookie").split(";")[0];
  const handle = (await page.text()).match(/name="handle" value="([^"]+)"/)[1];
  const allowed = await call("/authorize", 303, {
    headers: { cookie: browser, origin }, method: "POST", body: new URLSearchParams({ handle, decision: "allow" }),
  });
  const code = new URL(allowed.headers.get("location")).searchParams.get("code");
  const token = fields => call("/oauth/token", 200, {
    method: "POST", body: new URLSearchParams({ client_id: "muse", ...fields }),
  });
  const tokens = await token({ grant_type: "authorization_code", redirect_uri: redirect, code_verifier: verifier, code });
  const { access_token } = await tokens.json();
  const headers = { authorization: "Bearer " + access_token, "Idempotency-Key": randomUUID() };
  const path = "/api/agent/stocks";
  const save = status => call(path, status, {
    headers, method: "POST", body: JSON.stringify({ url: "https://speakerdeck.com/example/demo" }),
  });
  const stock = await (await save(201)).json();
  assert.equal((await (await save(200)).json()).id, stock.id);
  assert.equal((await (await call(path, 200, { headers })).json()).items[0].id, stock.id);
  for (let i = 2; i < 10; i++) await (await save(200)).json();
  const limited = await save(429);
  assert.equal(limited.headers.get("Retry-After"), "60");
  for (let i = 1; i < 60; i++) await (await call(path, 200, { headers })).json();
  const limitedList = await call(path, 429, { headers });
  assert.equal((await limitedList.json()).error, "rate_limit_exceeded");
  await (await call("/api/stocks", 200, { headers: { cookie } })).json();
  await token({ token: access_token, token_type_hint: "access_token" });
  await call(path, 401, { headers });
  console.log("Built Worker passed discovery, consent, exchange, save, retry, list, rate limits, Web access and revocation checks.");
} finally {
  await worker.dispose();
}
