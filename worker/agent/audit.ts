import type { D1Database } from "@cloudflare/workers-types";

export interface Agent {
  clientId: string;
  scope: string[];
}

export function audit(db: D1Database, user: string, agent: Agent, operation: string,
  target: string | null = null, key: string | null = null, url: string | null = null) {
  return db.prepare(
    "INSERT INTO agent_audit (user_id, client_id, scope, operation, target_id, request_key, canonical_url) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).bind(user, agent.clientId, agent.scope.join(" "), operation, target, key, url);
}

export async function replay(db: D1Database, user: string, agent: Agent, key: string, url: string) {
  const row = await db.prepare(
    "SELECT target_id, canonical_url FROM agent_audit WHERE user_id = ? AND client_id = ? AND request_key = ?",
  ).bind(user, agent.clientId, key).first<{ target_id: string; canonical_url: string }>();
  if (!row) return null;
  return row.canonical_url === url
    ? Response.json({ id: row.target_id })
    : Response.json({ error: "Idempotency key already used" }, { status: 409 });
}
