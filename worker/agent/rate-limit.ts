import type { Env } from "../types";
import { digest } from "./identity";

export const limits = { list: 60, create: 10 } as const;

function denied(status: 429 | 503) {
  const error = status === 429 ? "rate_limit_exceeded" : "temporarily_unavailable";
  return Response.json({ error }, {
    status,
    headers: {
      "Retry-After": "60",
      "Access-Control-Expose-Headers": "Retry-After",
      "Cache-Control": "no-store",
    },
  });
}

export async function limitAgent(
  service: Env["AGENT_LIMITER"],
  userId: string,
  clientId: string,
  operation: keyof typeof limits,
): Promise<Response | null> {
  if (!service) return denied(503);
  try {
    const key = await digest(JSON.stringify(["slide-stock", userId, clientId]));
    const result = await service.fetch(new Request("https://limiter.internal/" + operation, {
      method: "POST", body: key, redirect: "manual", signal: AbortSignal.timeout(3000),
    }));
    if (result.status === 204) return null;
    return denied(result.status === 429 ? 429 : 503);
  } catch {
    return denied(503);
  }
}
