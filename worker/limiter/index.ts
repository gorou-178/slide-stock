interface LimiterEnv {
  LIST: RateLimit;
  CREATE: RateLimit;
}

export async function checkLimit(request: Request, env: LimiterEnv): Promise<Response> {
  const path = new URL(request.url).pathname;
  if (request.method !== "POST" || (path !== "/list" && path !== "/create")) {
    return new Response(null, { status: 404 });
  }
  const key = await request.text();
  if (!/^[A-Za-z0-9_-]{43}$/.test(key)) return new Response(null, { status: 400 });
  const binding = path === "/list" ? env.LIST : env.CREATE;
  try {
    const { success } = await binding.limit({ key });
    return new Response(null, { status: success ? 204 : 429 });
  } catch {
    return new Response(null, { status: 503 });
  }
}

export default { fetch: checkLimit } satisfies ExportedHandler<LimiterEnv>;
