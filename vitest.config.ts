import {
  defineWorkersConfig,
  readD1Migrations,
} from "@cloudflare/vitest-pool-workers/config";
import limiter from "./worker/limiter/wrangler.json";
import path from "node:path";

export default defineWorkersConfig(async () => {
  const migrationsPath = path.join(__dirname, "migrations");
  const migrations = await readD1Migrations(migrationsPath);

  return {
    test: {
      globals: true,
      exclude: ["e2e/**", "node_modules/**"],
      poolOptions: {
        workers: {
          wrangler: {
            configPath: "./wrangler.test.toml",
          },
          miniflare: {
            ratelimits: Object.fromEntries(limiter.ratelimits.map(({ name, simple }) =>
              [name, { simple: { limit: simple.limit, period: simple.period as 60 } }])),
            d1Databases: ["DB"],
            bindings: {
              TEST_MIGRATIONS: migrations,
              TEST_MODE: "true",
            },
          },
        },
      },
    },
  };
});
