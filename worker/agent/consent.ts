import type { OAuthHelpers, GrantSummary } from "@cloudflare/workers-oauth-provider";
import { sessionAuth } from "../middleware/session-auth";
import type { Env } from "../types";
import { scopes } from "./discovery";

const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");

function page(title: string, account: string, body: string, headers = new Headers(), callback?: string) {
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("Cache-Control", "no-store");
  headers.set("Referrer-Policy", "same-origin");
  const destination = callback ? " " + new URL(callback).origin : "";
  headers.set("Content-Security-Policy", `default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'${destination}`);
  return new Response(`<!doctype html><html lang="ja"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1"><title>${title} | Slide Stock</title>
    <style>body{background:#f4f6fa;color:#182844;font:16px/1.7 system-ui;margin:0}
    main{max-width:36rem;margin:5vh auto;padding:clamp(1rem,5vw,2.5rem);background:white;border-radius:1rem;overflow-wrap:anywhere}
    h1{font-size:1.5rem}h2{font-size:1.15rem}section{border-top:1px solid #dbe1ea;padding:1rem 0}
    button{font:inherit;color:#fff;background:#2457bc;border:0;padding:.6rem 1.2rem;border-radius:.4rem;cursor:pointer}
    button[value=deny],section button{background:#edf1f7;color:#243c64}a{color:#2457bc}</style>
    <main><a href="/stocks">Slide Stock</a><h1>${title}</h1><p>${escape(account)}</p>${body}</main></html>`, { headers });
}

function permissions(scope: string[]) {
  return "<ul>" + scope.map(s => `<li>${escape(scopes[s] ?? s)}</li>`).join("") + "</ul>";
}

function redirect(location: string, headers = new Headers()) {
  headers.set("Location", location);
  headers.set("Cache-Control", "no-store");
  headers.set("Referrer-Policy", "same-origin");
  return new Response(null, { status: 303, headers });
}

export async function consent(request: Request, env: Pick<Env, "DB" | "SESSION_SECRET">, oauth: OAuthHelpers, report: (stage: "authorization_parameters" | "consent_details" | "consent_storage") => void) {
  const url = new URL(request.url);
  const post = request.method === "POST";
  if (post && request.headers.get("origin") !== url.origin) return new Response(null, { status: 403 });
  const auth = await sessionAuth(request, env);
  if (!auth) {
    if (post) return new Response("Session expired", { status: 401 });
    return redirect("/api/auth/login?return_to=" + encodeURIComponent(url.pathname + url.search));
  }
  const { userId } = auth;
  const account = await env.DB.prepare("SELECT email FROM users WHERE id = ?").bind(userId).first<string>("email");
  if (!account) return new Response("Account unavailable", { status: 401 });
  const form = post ? await request.formData() : null;
  if (url.pathname === "/connections") {
    const grants: GrantSummary[] = [];
    let cursor: string | undefined;
    do {
      const result = await oauth.listUserGrants(userId, cursor ? { cursor } : {});
      grants.push(...result.items);
      cursor = result.cursor;
    } while (cursor);
    if (form) {
      const grant = grants.find(g => g.id === form.get("grant"));
      if (!grant) return new Response("Grant not found", { status: 404 });
      await oauth.revokeGrant(grant.id, userId);
      return redirect("/connections");
    }
    const connections = grants.map(g =>
      `<section><h2>${escape(g.metadata?.name ?? g.clientId)}</h2><bdi>${escape(g.clientId)}</bdi>${permissions(g.scope)}
      <form method="post"><button name="grant" value="${escape(g.id)}">連携を解除</button></form></section>`
    ).join("") || "<p>連携中のエージェントはありません。</p>";
    return page("連携中のエージェント", account, '<p><a href="/connect">エージェント接続手順</a></p>' + connections);
  }
  if (!form) {
    report("authorization_parameters");
    const parsed = await oauth.parseAuthRequest(request);
    if (parsed.codeChallengeMethod !== "S256" || !parsed.codeChallenge || !parsed.scope.length ||
      parsed.scope.some(s => !Object.hasOwn(scopes, s))) return new Response("Invalid scope or PKCE", { status: 400 });
    report("consent_details");
    const client = await oauth.describeConsent(parsed);
    const transaction = { ...parsed, accountId: userId };
    report("consent_storage");
    const { handle, headers } = await oauth.beginConsent(transaction);
    return page("スライドへのアクセスを許可しますか？", account,
      `<h2><bdi>${escape(client.clientName)}</bdi></h2>申請元（自己申告名）<br><bdi>${escape(parsed.clientId)}</bdi>
      ${permissions(parsed.scope)}<p>連携を解除するまでアクセスを更新できます。</p>
      <p>戻り先<br><bdi>${escape(parsed.redirectUri)}</bdi></p>
      <form method="post" action="/authorize"><input type="hidden" name="handle" value="${escape(handle)}">
      <button name="decision" value="deny">拒否する</button> <button name="decision" value="allow">許可する</button></form>`, headers, parsed.redirectUri);
  }
  const handle = String(form.get("handle"));
  if (form.get("decision") === "deny") {
    const denied = await oauth.denyConsent(request, handle);
    return redirect(denied.redirectTo, denied.headers);
  }
  if (form.get("decision") !== "allow") return new Response("Invalid decision", { status: 400 });
  const approved = await oauth.approveConsent(request, handle);
  const parsed = approved.request;
  if (!("accountId" in parsed) || parsed.accountId !== userId) return new Response("Account changed", { status: 403 });
  const client = await oauth.describeConsent(parsed);
  const result = await oauth.completeAuthorization({
    request: parsed, scope: parsed.scope, userId, metadata: { name: client.clientName }, props: { userId },
    revokeExistingGrants: false,
  });
  return redirect(result.redirectTo, approved.headers);
}
