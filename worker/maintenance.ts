const notice = `<!doctype html>
<html lang="ja">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>メンテナンス中 | Slide Stock</title>
<style>
  body{margin:0;background:#f8f9fa;color:#202124;font:16px/1.8 system-ui}
  main{max-width:32rem;margin:12vh auto;padding:2rem}
  strong{color:#1557b0}h1{font-size:1.5rem}
</style>
<main>
  <strong>Slide Stock</strong>
  <h1>ただいまメンテナンス中です</h1>
  <p>ご不便をおかけしています。5分ほど待ってから、もう一度アクセスしてください。</p>
</main>
</html>`;

export function maintenanceResponse(request: Request, mode?: string): Response | null {
  if (mode !== "all" && mode !== "agent") return null;
  const { pathname } = new URL(request.url);
  if (mode === "agent" && pathname !== "/api/agent" && !pathname.startsWith("/api/agent/")) return null;

  const json = pathname.startsWith("/api/") || pathname.startsWith("/oauth/") ||
    pathname.startsWith("/.well-known/") || pathname === "/openapi.json";
  const body = json ? JSON.stringify({ error: "temporarily_unavailable" }) : notice;
  return new Response(request.method === "HEAD" ? null : body, {
    status: 503,
    headers: {
      "Content-Type": json ? "application/json" : "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Retry-After": "300",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
    },
  });
}
