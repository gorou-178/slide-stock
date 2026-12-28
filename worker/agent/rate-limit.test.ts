import { beforeAll, expect, it } from "vitest";
import { env } from "cloudflare:test";
import { applyMigrationsAndSeed, TEST_USERS } from "../../test/helpers";
import { limitAgent } from "./rate-limit";

beforeAll(applyMigrationsAndSeed);
const user = TEST_USERS[0].id;
const client = "https://agent.example/app";

it("admits only ten concurrent writes and separates users, clients and operations", async () => {
  const write = () => limitAgent(env.DB, user, client, "create");
  const responses = await Promise.all(Array.from({ length: 14 }, write));
  expect(responses.filter(r => r === null)).toHaveLength(10);
  expect(responses.filter(r => r?.status === 429)).toHaveLength(4);
  expect(await limitAgent(env.DB, TEST_USERS[1].id, client, "create")).toBeNull();
  expect(await limitAgent(env.DB, user, "muse", "create")).toBeNull();
  expect(await limitAgent(env.DB, user, client, "list")).toBeNull();
});

it("releases one slot when only the oldest of sixty reads expires", async () => {
  const read = () => limitAgent(env.DB, user, client, "list");
  for (let i = 0; i < 60; i++) expect(await read()).toBeNull();
  await env.DB.prepare("UPDATE agent_rate_limits SET expires = unixepoch('subsec') + 15.9 WHERE rowid = (SELECT min(rowid) FROM agent_rate_limits)").run();
  const blocked = await read();
  expect(blocked?.status).toBe(429);
  expect(Number(blocked?.headers.get("Retry-After"))).toBeGreaterThanOrEqual(15);
  expect(Number(blocked?.headers.get("Retry-After"))).toBeLessThanOrEqual(16);
  await env.DB.prepare("UPDATE agent_rate_limits SET expires = 0 WHERE rowid = (SELECT min(rowid) FROM agent_rate_limits)").run();
  expect(await read()).toBeNull();
  expect((await read())?.status).toBe(429);
  expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM agent_rate_limits").first("n")).toBe(60);
});
