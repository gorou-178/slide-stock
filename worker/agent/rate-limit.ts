export const limits = { list: 60, create: 10 } as const;

export async function limitAgent(
  db: D1Database,
  userId: string,
  clientId: string,
  operation: keyof typeof limits,
): Promise<Response | null> {
  const bucket = [userId, clientId, operation];
  const match = "user_id = ? AND client_id = ? AND operation = ?";
  const [, admission, window] = await db.batch<{ remaining: number }>([
    db.prepare("DELETE FROM agent_rate_limits WHERE expires <= unixepoch('subsec')"),
    db.prepare(`INSERT INTO agent_rate_limits (user_id, client_id, operation, expires)
      SELECT ?, ?, ?, unixepoch('subsec') + 60
      WHERE (SELECT count(*) FROM agent_rate_limits WHERE ${match}) < ?`)
      .bind(...bucket, ...bucket, limits[operation]),
    db.prepare(`SELECT min(expires) - unixepoch('subsec') AS remaining
      FROM agent_rate_limits WHERE ${match}`).bind(...bucket),
  ]);
  if (admission.meta.changes === 1) return null;
  const retryAfter = Math.max(1, Math.ceil(window.results[0].remaining));
  return Response.json({ error: "rate_limit_exceeded" }, {
    status: 429,
    headers: {
      "Retry-After": String(retryAfter),
      "Access-Control-Expose-Headers": "Retry-After",
      "Cache-Control": "no-store",
    },
  });
}
