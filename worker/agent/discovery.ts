import { limits } from "./rate-limit";

export const scopes: Record<string, string> = {
  "stocks:read": "保存したスライドの一覧と個人メモを読み取ります。保存内容は変わりません。",
  "stocks:write": "あなたのアカウントにスライドを追加します。追加したスライドは後で削除できます。",
};

export function poppy(url: URL) {
  return Response.json({
    protocol_version: "1.0",
    organization: { name: "Slide Stock", domain: url.hostname },
    auth: {
      scopes,
      scope_hints: {
        "stocks:read": { changes: "none", personal_data: true },
        "stocks:write": { changes: "reversible", personal_data: true },
      },
    },
    apis: [{ type: "openapi", url: url.origin + "/openapi.json", description: "List and save public slides" }],
  });
}

export function openapi(origin: string) {
  const id = { type: "string" };
  const stock = { type: "object", properties: {
    id, title: { type: ["string", "null"] }, canonical_url: { type: "string", format: "uri" },
    memo_text: { type: ["string", "null"] },
  } };
  const json = (schema: object) => ({ "application/json": { schema } });
  const limited = (limit: number) => ({
    description: `Approximate limit of ${limit} requests per 60 seconds per user, client and Cloudflare location. Retry after 60 seconds.`,
    headers: { "Retry-After": { description: "Seconds to wait", schema: { type: "integer", minimum: 1 } } },
    content: json({ type: "object", properties: { error: { const: "rate_limit_exceeded" } } }),
  });
  const saved = { description: "Saved stock", content: json({ type: "object", properties: { id } }) };
  return Response.json({
    openapi: "3.1.0", info: { title: "Slide Stock", version: "1.0" }, servers: [{ url: origin }],
    components: { securitySchemes: { oauth: { type: "oauth2", flows: { authorizationCode: {
      authorizationUrl: origin + "/authorize", tokenUrl: origin + "/oauth/token", scopes,
    } } } } },
    paths: { "/api/agent/stocks": {
      get: {
        operationId: "listStocks", security: [{ oauth: ["stocks:read"] }],
        parameters: [
          { name: "cursor", in: "query", schema: { type: "string" } },
          { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 100 } },
        ],
        responses: { 429: limited(limits.list), 200: { description: "Your slides and notes", content: json({ type: "object", properties: {
          items: { type: "array", items: stock }, next_cursor: { type: ["string", "null"] }, has_more: { type: "boolean" },
        } }) } },
      },
      post: {
        operationId: "saveStock", security: [{ oauth: ["stocks:write"] }],
        parameters: [{ name: "Idempotency-Key", in: "header", schema: { type: "string", pattern: "^[!-~]{1,128}$" } }],
        requestBody: { required: true, content: json({ type: "object", required: ["url"], properties: {
          url: { type: "string", format: "uri", description: "Public SpeakerDeck, Docswell or Google Slides URL" },
        } }) },
        responses: { 200: saved, 201: saved, 429: limited(limits.create), 409: { description: "Duplicate stock or conflicting key" } },
      },
    } },
  });
}
