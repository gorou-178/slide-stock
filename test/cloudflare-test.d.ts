import type { Env } from "../worker/types";
import type { D1Migration } from "@cloudflare/vitest-pool-workers/config";

declare module "cloudflare:test" {
  interface ProvidedEnv extends Env {
    LIST: RateLimit;
    CREATE: RateLimit;
    TEST_MIGRATIONS: D1Migration[];
  }
}
