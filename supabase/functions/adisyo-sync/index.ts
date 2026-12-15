// LADİN ERP · Adisyo'dan günlük satışları çekme
// Sadece sisteme giriş yapmış ve e-postası listede olan kişiler kullanabilir.
// Uygulama, gün sonu ekranında bir şubenin bir gününü ister; bu fonksiyon Adisyo'dan o günün
// (07:00 → ertesi gün 07:00) kapanan siparişlerini çeker, sade bir özet olarak geri döner.
// Stok düşümü ve kayıt uygulamanın içinde, Excel yüklemesiyle aynı yoldan yapılır.
//
// Gerekli gizli anahtarlar (Supabase → Edge Functions → Secrets), her şube için bir tane:
//   ADISYO_SERDIVAN, ADISYO_UZUN_CARSI, ADISYO_KURU_KAHVE
//   Değer: Adisyo panelinde External API → Tanımlamalar'da görünen anahtar.
// Eski yöntemle (Adisyo'nun verdiği api-key + her şubeye api-secret) çalışılacaksa ayrıca:
//   ADISYO_API_KEY (ortak), ADISYO_CONSUMER (isteğe bağlı, firma adı) — o zaman şube anahtarları api-secret olur.
// JWT doğrulaması kapalı; üyelik kontrolünü fonksiyon kendisi yapar.
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const PUB = "sb_publishable_rDBcgDZ_0PP4ywaFluYliA_ZlCVj8sc";
const BASE = "https://ext.adisyo.com/api/External/v2";
const out = (o: unknown, s = 200) =>
  new Response(JSON.stringify(o), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });

// "LADİN Uzun Çarşı" -> "UZUN_CARSI"
const secretName = (branch: string) =>
  "ADISYO_" +
  String(branch || "")
    .replace(/^.*·\s*/, "")
    .toLocaleUpperCase("tr")
    .replace(/LADİN|LADIN|ADA ARS/g, "")
    .replace(/Ç/g, "C").replace(/Ğ/g, "G").replace(/[İI]/g, "I").replace(/Ö/g, "O").replace(/Ş/g, "S").replace(/Ü/g, "U")
    .replace(/[^A-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");

// Adisyo tarihleri saat dilimi yazmıyorsa Türkiye saati (+03:00) kabul edilir.
const toMs = (s: unknown) => {
  const t = String(s || "").trim();
  if (!t) return NaN;
  const iso = t.replace(" ", "T");
  return Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(iso) ? iso : iso + "+03:00");
};
const hhmm = (ms: number) => {
  if (!isFinite(ms)) return "";
  const d = new Date(ms + 3 * 3600e3);
  return String(d.getUTCHours()).padStart(2, "0") + ":" + String(d.getUTCMinutes()).padStart(2, "0");
};
const n = (v: unknown) => (typeof v === "number" ? v : Number(String(v ?? "").replace(",", ".")) || 0);
type Any = Record<string, any>;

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

    const body = await req.json().catch(() => ({}));
    const branch = String(body?.branch || "");
    const date = String(body?.date || "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !branch) return out({ error: "bad_request" }, 400);
    const sn = secretName(branch);
    const key = Deno.env.get(sn);
    if (!key) return out({ error: "no_key", secret: sn }, 500);
    const legacy = Deno.env.get("ADISYO_API_KEY");
    const headers: Record<string, string> = legacy
      ? { "x-api-key": legacy, "x-api-secret": key, "x-api-consumer": Deno.env.get("ADISYO_CONSUMER") || branch }
      : { "x-restaurant-key": key };

    // iş günü: o gün 07:00 → ertesi gün 07:00 (Türkiye saati)
    // Adisyo: CompletedOrders 40 saniyede 1 kez çağrılabilir. Bu yüzden her çağrıda TEK sayfa çekilir,
    // sayfalar arasındaki bekleme uygulamada yapılır.
    const from = Date.parse(date + "T07:00:00+03:00"), to = from + 24 * 3600e3;
    const page = Math.max(1, Math.floor(n(body?.page)) || 1);
    const start = new Date(from).toISOString().slice(0, 19).replace("T", " ");
    const u = `${BASE}/CompletedOrders?page=${page}&startDate=${encodeURIComponent(start)}&includeCancelled=false`;
    const a = await fetch(u, { headers });
    const j: Any = await a.json().catch(() => ({}));
    const msg = String(j?.message || j?.Message || "");
    if (!a.ok || (j?.status && n(j.status) !== 100 && !Array.isArray(j?.orders))) {
      if (/limit/i.test(msg)) return out({ error: "rate", message: msg }, 429);
      return out({ error: "adisyo", status: a.status, message: msg }, 502);
    }
    const list: Any[] = j.orders || [];
    const pageCount = Math.max(1, n(j.pageCount) || Math.ceil(n(j.totalCount) / 100) || 1);
    const orders = list.map((o) => {
      const ms = toMs(o.insertDate);
      let ikram = 0;
      const pays: { name: string; amount: number }[] = [];
      for (const p of o.payments || []) {
        const nm = String(p.paymentName || "").trim(), am = n(p.amount);
        if (nm.toLocaleLowerCase("tr").includes("ikram")) ikram += am;
        else if (am) pays.push({ name: nm, amount: am });
      }
      const pdisc = (o.products || []).reduce((t: number, p: Any) => t + n(p.discountAmount), 0);
      const cust = typeof o.customer === "string" ? o.customer : [o.customer?.name, o.customer?.surname].filter(Boolean).join(" ");
      const prods = (o.products || []).filter((p: Any) => !p.cancelReason && !p.parentId);
      const lines: Any[] = [];
      for (const p of prods) {
        const q = n(p.quantity);
        lines.push({ name: String(p.productName || "").trim(), cat: String(p.groupName || ""), q, total: n(p.totalAmount), unit: n(p.unitPrice), disc: n(p.discountAmount) });
        for (const f of p.features || []) lines.push({ name: String(f.featureName || f.featureProductName || "").trim(), cat: "Seçenek", q, total: n(f.additionalPrice) * q, unit: n(f.additionalPrice), disc: 0 });
      }
      return {
        ms,
        cancel: /iptal|cancel/.test(String(o.status || "").toLocaleLowerCase("tr")),
        o: String(o.orderNumber || o.id || ""),
        tot: pays.reduce((t, p) => t + p.amount, 0),
        disc: (n(o.discountAmount) || pdisc) + ikram,
        h: hhmm(ms),
        c: hhmm(toMs(o.updateDate)),
        ch: /take|gel|paket|delivery/i.test(String(o.orderType || "")) ? "Gel Al" : "Masa",
        note: [o.orderNote, o.waiterName ? "Kullanıcı: " + o.waiterName : "", cust ? "Müşteri: " + cust : "", o.tableName ? "Masa: " + o.tableName : ""]
          .map((x) => String(x || "").trim()).filter(Boolean).join(" · "),
        pays,
        items: prods
          .map((p: Any, i: number) => ({ p, i, t: toMs(p.insertDate) }))
          .sort((x: Any, y: Any) => (isFinite(x.t) && isFinite(y.t) && x.t !== y.t ? x.t - y.t : x.i - y.i))
          .flatMap(({ p }: Any) => [
            { n: String(p.productName || "").trim(), q: n(p.quantity) || 1 },
            ...(p.features || []).map((f: Any) => ({ n: String(f.featureName || f.featureProductName || "").trim(), q: n(p.quantity) || 1 })),
          ]),
        lines,
      };
    });
    const res: Any = { branch, date, from, to, page, pageCount, totalCount: n(j.totalCount), orders };
    if (body?.probe && page === 1) res.sample = list[0] || null;
    return out(res);
  } catch (e) {
    return out({ error: "server", message: String(e) }, 500);
  }
});
