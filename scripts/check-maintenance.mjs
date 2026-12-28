import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { Miniflare, Response } from "miniflare";

const root = "dist/_worker.js/";
const modules = ["index.js", ...readdirSync(root, { recursive: true }).filter(f => f.endsWith(".mjs"))]
  .map(file => ({ type: "ESModule", path: root + file }));
const origin = "https://stock.example";

async function check(mode) {
  const mf = new Miniflare({
    modules,
    compatibilityDate: "2025-02-14",
    compatibilityFlags: ["nodejs_compat", "global_fetch_strictly_public"],
    bindings: { CALLBACK_URL: origin + "/api/auth/callback", MAINTENANCE_MODE: mode },
    kvNamespaces: ["OAUTH_KV"],
    serviceBindings: {
      ASSETS: request => new Response("static " + new URL(request.url).pathname),
    },
  });
  const request = (path, method = "GET") =>
    mf.dispatchFetch(origin + path, { method, redirect: "manual" });
  try {
    for (const [path, normal] of [
      ["/", 200], ["/stocks", 200], ["/styles/global.css", 200], ["/connect", 200],
      ["/api/health", 200], ["/api/stocks", 401], ["/connections", 303], ["/authorize", 303],
      ["/openapi.json", 200], ["/.well-known/poppy.json", 200], ["/.well-known/oauth-authorization-server", 200],
    ]) {
      const response = await request(path);
      assert.equal(response.status, mode === "all" ? 503 : normal, mode + " " + path);
      if (mode === "all" && path === "/") assert.match(await response.text(), /メンテナンス/);
      if (mode !== "all" && path === "/styles/global.css") assert.equal(await response.text(), "static " + path);
    }
    assert.equal((await request("/oauth/token", "POST")).status, mode === "all" ? 503 : 401);
    assert.equal((await request("/api/agent/stocks")).status, mode === "off" ? 401 : 503);
    console.log("Passed maintenance mode " + mode);
  } finally {
    await mf.dispose();
  }
}

for (const mode of ["off", "agent", "all"]) await check(mode);
const routes = JSON.parse(readFileSync("dist/_routes.json", "utf8"));
assert.deepEqual(routes.include, ["/*"]);
assert.deepEqual(routes.exclude, []);
