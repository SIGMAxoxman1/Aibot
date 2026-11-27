// وسيط (proxy) بين لوحة التحكم وواجهة البوت. يحافظ على سرية BOT_API_TOKEN في الخادم.
// يمكن حماية اللوحة بكلمة مرور عبر DASHBOARD_PASSWORD.
export const dynamic = "force-dynamic";

const BOT_URL = process.env.BOT_API_URL || "http://127.0.0.1:3001";

async function forward(req: Request, ctx: { params: Promise<{ path: string[] }> }) {
  const password = process.env.DASHBOARD_PASSWORD;
  if (password && req.headers.get("x-dashboard-password") !== password) {
    return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }

  const { path } = await ctx.params;
  const incoming = new URL(req.url);
  const target = `${BOT_URL}/api/${path.join("/")}${incoming.search}`;
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (process.env.BOT_API_TOKEN) headers["x-token"] = process.env.BOT_API_TOKEN;

  try {
    const res = await fetch(target, {
      method: req.method,
      headers,
      body: req.method === "GET" || req.method === "HEAD" ? undefined : await req.text(),
      cache: "no-store",
      signal: AbortSignal.timeout(120000),
    });
    const text = await res.text();
    return new Response(text, {
      status: res.status,
      headers: { "content-type": "application/json; charset=utf-8" },
    });
  } catch {
    return Response.json(
      { ok: false, error: "bot_unreachable", hint: "البوت غير شغّال بعد. انتظر ثوانٍ أو شغّله: npm run bot" },
      { status: 503 },
    );
  }
}

export const GET = forward;
export const POST = forward;
