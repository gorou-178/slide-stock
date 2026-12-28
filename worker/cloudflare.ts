import type { Env } from "./types";
import { createExports as astroExports } from "@astrojs/cloudflare/entrypoints/server.js";
import type { SSRManifest } from "astro";
import { handleAgent } from "./agent/server";
import { maintenanceResponse } from "./maintenance";
import { agentPaths } from "./agent/paths";

export function createExports(manifest: SSRManifest) {
  const astro = astroExports(manifest).default;
  type Runtime = Parameters<typeof astro.fetch>;
  return {
    default: {
      fetch(request: Runtime[0], env: Runtime[1] & Env, context: Runtime[2]) {
        const unavailable = maintenanceResponse(request, env.MAINTENANCE_MODE);
        if (unavailable) return unavailable;
        if (agentPaths.includes(new URL(request.url).pathname)) {
          return handleAgent(request, env, context);
        }
        return astro.fetch(request, env, context);
      },
    },
  };
}
