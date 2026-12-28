import { expect, it, vi } from "vitest";
import { checkLimit } from "./index";

const key = "a".repeat(43);
const request = (operation: string, body = key) =>
  new Request("https://limiter.internal/" + operation, { method: "POST", body });

it("uses independent native bindings for reads and writes", async () => {
  const LIST = { limit: vi.fn().mockResolvedValue({ success: true }) };
  const CREATE = { limit: vi.fn().mockResolvedValue({ success: false }) };
  expect((await checkLimit(request("list"), { LIST, CREATE })).status).toBe(204);
  expect((await checkLimit(request("create"), { LIST, CREATE })).status).toBe(429);
  for (const binding of [LIST, CREATE]) {
    expect(binding.limit).toHaveBeenCalledExactlyOnceWith({ key });
  }
});

it("rejects invalid requests and fails closed on provider errors", async () => {
  const binding = { limit: vi.fn().mockRejectedValue(new Error("Unavailable")) };
  const env = { LIST: binding, CREATE: binding };
  expect((await checkLimit(request("delete"), env)).status).toBe(404);
  expect((await checkLimit(request("list", "bad"), env)).status).toBe(400);
  expect(binding.limit).not.toHaveBeenCalled();
  expect((await checkLimit(request("create"), env)).status).toBe(503);
});
