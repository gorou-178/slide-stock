import { expect, it, vi } from "vitest";
import { limitAgent } from "./rate-limit";

it("sends only a stable opaque key and separates callers and operations", async () => {
  const keys: string[] = [];
  const service = {
    async fetch(request: Request) {
      expect(request.headers.has("Authorization")).toBe(false);
      expect(request.headers.has("Cookie")).toBe(false);
      const key = await request.text();
      expect(key).toMatch(/^[A-Za-z0-9_-]{43}$/);
      keys.push(request.url + ":" + key);
      return new Response(null, { status: 204 });
    },
  };
  expect(await limitAgent(service, "user1", "muse", "list")).toBeNull();
  await limitAgent(service, "user1", "muse", "list");
  await limitAgent(service, "user2", "muse", "list");
  await limitAgent(service, "user1", "https://agent.example/app", "list");
  await limitAgent(service, "user1", "muse", "create");
  expect(keys[0]).toBe(keys[1]);
  expect(new Set(keys).size).toBe(4);
});

it("returns a conservative wait for an approximate limit", async () => {
  const service = { fetch: async () => new Response(null, { status: 429 }) };
  const response = await limitAgent(service, "user", "muse", "create");
  expect(response?.status).toBe(429);
  expect(response?.headers.get("Retry-After")).toBe("60");
  expect(response?.headers.get("Cache-Control")).toBe("no-store");
});

it("fails closed when the private Worker is absent, broken or unexpected", async () => {
  for (const service of [undefined, { fetch: vi.fn().mockRejectedValue(new Error("Offline")) },
    { fetch: async () => new Response("Unexpected") }]) {
    const response = await limitAgent(service, "user", "muse", "list");
    expect(response?.status).toBe(503);
    expect(await response?.json()).toEqual({ error: "temporarily_unavailable" });
  }
});
