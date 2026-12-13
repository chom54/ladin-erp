// LADİN ERP · fotoğraf okuma (fiş, irsaliye, fatura, sayım formu)
// Sadece sisteme giriş yapmış ve e-postası listede olan kişiler kullanabilir.
// Gerekli gizli anahtar: ANTHROPIC_API_KEY
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const PUB = "sb_publishable_rDBcgDZ_0PP4ywaFluYliA_ZlCVj8sc";
const out = (o: unknown, s = 200) =>
  new Response(JSON.stringify(o), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return out({ error: "method" }, 405);
  try {
    const auth = req.headers.get("Authorization") || "";
    if (!auth.startsWith("Bearer ")) return out({ error: "not_member" }, 401);
    const r = await fetch(Deno.env.get("SUPABASE_URL") + "/rest/v1/rpc/ladin_is_member", {
      method: "POST",
      headers: { apikey: req.headers.get("apikey") || PUB, Authorization: auth, "Content-Type": "application/json" },
      body: "{}",
    });
    if (!r.ok || (await r.json()) !== true) return out({ error: "not_member" }, 403);

    const key = Deno.env.get("ANTHROPIC_API_KEY");
    if (!key) return out({ error: "no_key" }, 500);

    const body = await req.json();
    const prompt = String(body?.prompt || "").slice(0, 60000);
    const images = (Array.isArray(body?.images) ? body.images : []).slice(0, 6);
    if (!prompt || !images.length) return out({ error: "bad_request" }, 400);
    const content: unknown[] = [];
    for (const im of images) {
      const data = String(im?.data || "");
      if (!data || data.length > 6_000_000) return out({ error: "too_large" }, 413);
      const mt = ["image/jpeg", "image/png", "image/webp", "image/gif"].includes(im?.media_type) ? im.media_type : "image/jpeg";
      content.push({ type: "image", source: { type: "base64", media_type: mt, data } });
    }
    content.push({ type: "text", text: prompt });

    const a = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({
        model: Deno.env.get("LADIN_MODEL") || "claude-sonnet-5-5",
        max_tokens: 4096,
        messages: [{ role: "user", content }],
      }),
    });
    const j = await a.json().catch(() => ({}));
    if (!a.ok) return out({ error: "api", status: a.status, message: j?.error?.message || "" }, 502);
    const text = (j.content || []).filter((c: { type: string }) => c.type === "text").map((c: { text: string }) => c.text).join("");
    return out({ text });
  } catch (e) {
    return out({ error: "server", message: String(e) }, 500);
  }
});
