import { expect, it } from "vitest";
import { maintenanceResponse } from "./maintenance";

const request = (path: string, method = "GET") => new Request("https://stock.example" + path, { method });

it.each([undefined, "off", "unknown"])("serves requests normally for %s", mode => {
  expect(maintenanceResponse(request("/api/agent/stocks"), mode)).toBeNull();
  expect(maintenanceResponse(request("/"), mode)).toBeNull();
});

it.each(["/api/agent", "/api/agent/stocks?limit=1", "/api/agent/future/"])("blocks only the agent namespace at %s", async path => {
  for (const method of ["GET", "POST", "PUT", "OPTIONS", "DELETE", "HEAD"]) {
    const response = maintenanceResponse(request(path, method), "agent");
    expect(response?.status).toBe(503);
    expect(response?.headers.get("Retry-After")).toBe("300");
    expect(response?.headers.get("Cache-Control")).toBe("no-store");
    if (method === "HEAD") expect(response?.body).toBeNull();
    else expect(await response?.json()).toEqual({ error: "temporarily_unavailable" });
  }
});

it.each(["/api/agents", "/api/stocks", "/api/health", "/authorize", "/connections", "/oauth/token", "/openapi.json", "/.well-known/poppy.json", "/"])("keeps %s online in agent mode", path => {
  expect(maintenanceResponse(request(path), "agent")).toBeNull();
});

it.each(["/api/health", "/api/auth/callback", "/oauth/token", "/openapi.json", "/.well-known/oauth-protected-resource"])("returns JSON for %s in all mode", async path => {
  const response = maintenanceResponse(request(path), "all");
  expect(response?.status).toBe(503);
  expect(await response?.json()).toEqual({ error: "temporarily_unavailable" });
});

it("serves a standalone HTML notice without reflecting query parameters", async () => {
  const response = maintenanceResponse(request("/login?return_to=example"), "all");
  expect(response?.status).toBe(503);
  expect(response?.headers.get("Content-Type")).toContain("text/html");
  const html = await response?.text();
  expect(html).toContain("メンテナンス");
  expect(html).not.toContain("example");
  expect(maintenanceResponse(request("/", "HEAD"), "all")?.body).toBeNull();
});
