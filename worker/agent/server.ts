import {
  OAuthProvider, AuthorizationError, insufficientScope,
  type OAuthHelpers, type OAuthResourceAuth,
} from "@cloudflare/workers-oauth-provider";
import { decodeJwt } from "jose";
import type { Env } from "../types";
import { handleListStocks } from "../handlers/stocks";
import { handleCreateStock } from "../handlers/stock-create";
import { algorithms, resolveClient, verifyAssertion, verifySession } from "./identity";
import { poppy, openapi, scopes } from "./discovery";
import { consent } from "./consent";
import { audit } from "./audit";

type Bindings = Pick<Env, "DB" | "OAUTH_KV" | "SESSION_SECRET" | "CALLBACK_URL">;
type ProviderEnv = Bindings & { OAUTH_PROVIDER?: OAuthHelpers };
type Client = Awaited<ReturnType<typeof resolveClient>>;
const endpoint = "/oauth/token";
const api = "/api/agent/stocks";
const metadata = "/.well-known/oauth-authorization-server";

function error(code: string, status = 400) {
  return Response.json({ error: code }, { status, headers: { "Cache-Control": "no-store" } });
}

function clientRegistry(kv: KVNamespace, authenticated?: Client) {
  const clients = new Map<string, Promise<Client>>();
  return new Proxy(kv, {
    get(target, prop) {
      if (prop !== "get") {
        const value = Reflect.get(target, prop);
        return typeof value === "function" ? value.bind(target) : value;
      }
      return async (key: string, options?: KVNamespaceGetOptions<"json">) => {
        if (!key.startsWith("client:")) return target.get(key, options);
        const id = key.slice("client:".length);
        if (authenticated && authenticated.clientId !== id) return null;
        if (!clients.has(id)) clients.set(id, authenticated ? Promise.resolve(authenticated) : resolveClient(id));
        const { clientId, clientName, redirectUris } = await clients.get(id)!;
        return { clientId, clientName, redirectUris, tokenEndpointAuthMethod: "none" };
      };
    },
  });
}

async function authenticate(request: Request, env: Bindings, issuer: string) {
  if (request.headers.has("authorization") ||
    request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/x-www-form-urlencoded") {
    throw new Error("Invalid authentication method");
  }
  const body = new URLSearchParams(await request.text());
  const assertion = body.get("client_assertion");
  if (!assertion || assertion.length > 16384 || body.has("client_secret") ||
    body.get("client_assertion_type") !== "urn:ietf:params:oauth:client-assertion-type:jwt-bearer" ||
    [...body.keys()].some(key => body.getAll(key).length !== 1)) throw new Error("Invalid assertion");
  const id = body.get("client_id") ?? decodeJwt(assertion).iss;
  if (!id) throw new Error("Missing client ID");
  const client = await resolveClient(id);
  await verifyAssertion(env.DB, client, issuer, assertion);
  body.delete("client_assertion");
  body.delete("client_assertion_type");
  body.set("client_id", id);
  return { client, request: new Request(request.url, { method: "POST", body }) };
}

async function stocks(request: Request, env: Bindings, auth: OAuthResourceAuth) {
  const { userId, clientId, scope, token } = auth;
  if (!userId || !clientId || !scope) return error("invalid_token", 401);
  const version = request.headers.get("Poppy-Version");
  if (version !== null || request.headers.has("Poppy-Session")) {
    if (!version || !/^1\.\d+$/.test(version)) return error("version_unsupported");
    try {
      await verifySession(request, clientId, token);
    } catch {
      return error("invalid_session");
    }
  }
  const write = request.method === "POST";
  const required = write ? "stocks:write" : "stocks:read";
  if (!scope.includes(required)) return insufficientScope(auth, [required]);
  const agent = { clientId, scope };
  if (write) return handleCreateStock(request, env, { userId }, agent);
  const list = await handleListStocks(request, env, { userId });
  if (list.ok) await audit(env.DB, userId, agent, "list").run();
  return list;
}

export async function handleAgent(request: Request, env: Bindings, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  const origin = new URL(env.CALLBACK_URL).origin;
  if (url.origin !== origin || url.protocol !== "https:") return error("invalid_request");
  const path = url.pathname;
  if (path === "/.well-known/poppy.json") return poppy(url);
  if (path === "/openapi.json") return openapi(origin);
  if (!env.OAUTH_KV) return error("temporarily_unavailable", 503);
  const methods: Record<string, string[]> = {
    [endpoint]: ["POST"], [api]: ["GET", "POST"], "/authorize": ["GET", "POST"],
    "/connections": ["GET", "POST"], [metadata]: ["GET"], "/.well-known/oauth-protected-resource": ["GET"],
  };
  if (!methods[path]?.includes(request.method)) return error("invalid_request", 405);
  let client: Client | undefined;
  if (path === endpoint) {
    try {
      ({ client, request } = await authenticate(request, env, origin));
    } catch {
      return error("invalid_client", 401);
    }
  }
  const provider = new OAuthProvider<ProviderEnv>({
    apiRoute: api, authorizeEndpoint: "/authorize", tokenEndpoint: endpoint,
    scopesSupported: Object.keys(scopes), allowTokenExchangeGrant: false,
    resourceMetadata: { resource: origin, authorization_servers: [origin], scopes_supported: Object.keys(scopes) },
    apiHandler: { fetch: (req: Request, bindings: ProviderEnv, context: ExecutionContext) =>
      stocks(req, bindings, (context as ExecutionContext & { auth: OAuthResourceAuth }).auth) },
    defaultHandler: { fetch: (req, bindings) => consent(req, bindings, bindings.OAUTH_PROVIDER!) },
  });
  try {
    const response = await provider.fetch(request, {
      DB: env.DB, SESSION_SECRET: env.SESSION_SECRET, CALLBACK_URL: env.CALLBACK_URL,
      OAUTH_KV: clientRegistry(env.OAUTH_KV, client),
    }, {
      props: {}, waitUntil: task => ctx.waitUntil(task),
      passThroughOnException: () => ctx.passThroughOnException(),
    });
    if (path === metadata && response.ok) {
      return Response.json({
        ...await response.json<object>(), client_id_metadata_document_supported: true,
        token_endpoint_auth_methods_supported: ["private_key_jwt"],
        token_endpoint_auth_signing_alg_values_supported: algorithms,
        revocation_endpoint_auth_methods_supported: ["private_key_jwt"],
      });
    }
    if (path === api || path === endpoint) response.headers.set("Cache-Control", "no-store");
    return response;
  } catch (e) {
    if (e instanceof AuthorizationError) return error(e.code);
    if (path === "/authorize") return error("invalid_request");
    throw e;
  }
}
