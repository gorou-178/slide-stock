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
import { limitAgent } from "./rate-limit";
import { audit } from "./audit";

type Bindings = Pick<Env, "DB" | "AGENT_LIMITER" | "OAUTH_KV" | "MUSE_REDIRECT_URI" | "SESSION_SECRET" | "CALLBACK_URL">;
type ProviderEnv = Bindings & { OAUTH_PROVIDER?: OAuthHelpers };
type Client = Pick<Awaited<ReturnType<typeof resolveClient>>, "clientId" | "clientName" | "redirectUris">;

function museClient(uri?: string): Client | undefined {
  if (!uri) return;
  const url = new URL(uri);
  if (url.protocol !== "https:" || url.username || url.password || url.hash) return;
  return { clientId: "muse", clientName: "Muse", redirectUris: [uri] };
}
const endpoint = "/oauth/token";
const api = "/api/agent/stocks";
const metadata = "/.well-known/oauth-authorization-server";

function error(code: string, status = 400, description?: string) {
  return Response.json({ error: code, error_description: description }, { status, headers: { "Cache-Control": "no-store" } });
}

function clientRegistry(kv: KVNamespace, report: (stage: string) => void, muse?: Client, authenticated?: Client) {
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
        if (id === "muse" && !muse) return null;
        const registered = authenticated ?? (id === "muse" ? muse : undefined);
        if (!clients.has(id)) clients.set(id, registered ? Promise.resolve(registered) : resolveClient(id, report).then(client => {
          report("authorization_parameters");
          return client;
        }));
        const { clientId, clientName, redirectUris } = await clients.get(id)!;
        return { clientId, clientName, redirectUris, tokenEndpointAuthMethod: "none" };
      };
    },
  });
}

async function authenticate(request: Request, env: Bindings, issuer: string, muse?: Client) {
  if (request.headers.has("authorization") ||
    request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/x-www-form-urlencoded") {
    throw new Error("Invalid authentication method");
  }
  const body = new URLSearchParams(await request.text());
  const assertion = body.get("client_assertion");
  const keys = [...body.keys()];
  if (body.has("client_secret") || new Set(keys).size !== keys.length) throw new Error("Invalid parameters");
  if (muse && body.get("client_id") === muse.clientId && !body.has("client_assertion") && !body.has("client_assertion_type")) {
    return { client: muse, request: new Request(request.url, { method: "POST", body }) };
  }
  if (!assertion || assertion.length > 16384 ||
    body.get("client_assertion_type") !== "urn:ietf:params:oauth:client-assertion-type:jwt-bearer") throw new Error("Invalid assertion");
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
  const limited = await limitAgent(env.AGENT_LIMITER, userId, clientId, write ? "create" : "list");
  if (limited) return limited;
  const agent = { clientId, scope };
  if (write) return handleCreateStock(request, env, { userId }, agent);
  const list = await handleListStocks(request, env, { userId });
  if (list.ok) await audit(env.DB, userId, agent, "list").run();
  return list;
}

export async function handleAgent(request: Request, env: Bindings, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(request.url);
  const origin = new URL(env.CALLBACK_URL).origin;
  const path = url.pathname;
  if (url.origin !== origin || url.protocol !== "https:") {
    return error("invalid_request", 400, path === "/authorize" ? "authorization_origin" : undefined);
  }
  if (path === "/.well-known/poppy.json") return poppy(url);
  if (path === "/openapi.json") return openapi(origin);
  if (!env.OAUTH_KV) return error("temporarily_unavailable", 503);
  const methods: Record<string, string[]> = {
    [endpoint]: ["POST"], [api]: ["GET", "POST"], "/authorize": ["GET", "POST"],
    "/connections": ["GET", "POST"], [metadata]: ["GET"], "/.well-known/oauth-protected-resource": ["GET"],
  };
  if (!methods[path]?.includes(request.method)) {
    return error("invalid_request", 405, path === "/authorize" ? "authorization_method" : undefined);
  }
  const muse = museClient(env.MUSE_REDIRECT_URI);
  let client: Client | undefined;
  if (path === endpoint) {
    try {
      ({ client, request } = await authenticate(request, env, origin, muse));
    } catch {
      return error("invalid_client", 401);
    }
  }
  let stage = "account_lookup";
  const report = (value: string) => { stage = value; };
  const provider = new OAuthProvider<ProviderEnv>({
    apiRoute: api, authorizeEndpoint: "/authorize", tokenEndpoint: endpoint,
    scopesSupported: Object.keys(scopes), allowTokenExchangeGrant: false,
    resourceMetadata: { resource: origin, authorization_servers: [origin], scopes_supported: Object.keys(scopes) },
    apiHandler: { fetch: (req: Request, bindings: ProviderEnv, context: ExecutionContext) =>
      stocks(req, bindings, (context as ExecutionContext & { auth: OAuthResourceAuth }).auth) },
    defaultHandler: { fetch: (req, bindings) => consent(req, bindings, bindings.OAUTH_PROVIDER!, report) },
  });
  try {
    const response = await provider.fetch(request, {
      AGENT_LIMITER: env.AGENT_LIMITER, DB: env.DB, SESSION_SECRET: env.SESSION_SECRET, CALLBACK_URL: env.CALLBACK_URL,
      OAUTH_KV: clientRegistry(env.OAUTH_KV, report, muse, client),
    }, {
      props: {}, waitUntil: task => ctx.waitUntil(task),
      passThroughOnException: () => ctx.passThroughOnException(),
    });
    if (path === metadata && response.ok) {
      return Response.json({
        ...await response.json<object>(), client_id_metadata_document_supported: true,
        token_endpoint_auth_methods_supported: muse ? ["private_key_jwt", "none"] : ["private_key_jwt"],
        token_endpoint_auth_signing_alg_values_supported: algorithms,
        revocation_endpoint_auth_methods_supported: muse ? ["private_key_jwt", "none"] : ["private_key_jwt"],
      });
    }
    if (path === api || path === endpoint) response.headers.set("Cache-Control", "no-store");
    return response;
  } catch (e) {
    if (path === "/authorize" && request.method === "GET") {
      return error(e instanceof AuthorizationError ? e.code : "invalid_request", 400, stage);
    }
    if (e instanceof AuthorizationError) return error(e.code);
    if (path === "/authorize") return error("invalid_request");
    throw e;
  }
}
