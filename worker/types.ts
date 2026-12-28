import type { D1Database, KVNamespace } from "@cloudflare/workers-types";

export interface Env {
  DB: D1Database;
  OAUTH_KV: KVNamespace;
  AGENT_LIMITER?: { fetch(request: Request): Promise<Response> };
  MAINTENANCE_MODE?: string;
  MUSE_REDIRECT_URI?: string;
  TEST_MODE?: string;
  SESSION_SECRET: string;
  SESSION_MAX_AGE?: string;
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  CALLBACK_URL: string;
}
