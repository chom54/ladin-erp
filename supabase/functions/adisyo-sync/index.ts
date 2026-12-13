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
    const from = Date.parse(date + "T07:00:00+03:00"), to = from + 24 * 3600e3;
    const start = new Date(from - 3 * 3600e3).toISOString().slice(0, 19).replace("T", " "); // 3 saat pay
    const orders: Any[] = [];
    let page = 1, pages = 1;
    do {
      const u = `${BASE}/CompletedOrders?page=${page}&startDate=${encodeURIComponent(start)}&includeCancelled=false`;
      const a = await fetch(u, { headers });
      const j: Any = await a.json().catch(() => ({}));
      if (!a.ok) return out({ error: "adisyo", status: a.status, message: String(j?.message || j?.Message || "") }, 502);
      for (const o of j.orders || []) orders.push(o);
      pages = Math.max(1, n(j.pageCount) || Math.ceil(n(j.totalCount) / 100) || 1);
      page++;
    } while (page <= pages && page <= 60);

    const day = orders.filter((o) => {
      const t = toMs(o.insertDate);
      return t >= from && t < to && !/iptal|cancel/.test(String(o.status || "").toLocaleLowerCase("tr"));
    });

    // sipariş özeti (Ham Satış gibi) ve ürün toplamları (Ürün bazlı satış gibi)
    const ham = day.map((o) => {
      let ikram = 0;
      const pays: { name: string; amount: number }[] = [];
      for (const p of o.payments || []) {
        const nm = String(p.paymentName || "").trim(), a = n(p.amount);
        if (nm.toLocaleLowerCase("tr").includes("ikram")) ikram += a; // "İkram" ödeme tipi ciro değil, indirim sayılır
        else if (a) pays.push({ name: nm, amount: a });
      }
      const pdisc = (o.products || []).reduce((s: number, p: Any) => s + n(p.discountAmount), 0);
      const cust = typeof o.customer === "string" ? o.customer : [o.customer?.name, o.customer?.surname].filter(Boolean).join(" ");
      return {
        o: String(o.orderNumber || o.id || ""),
        tot: pays.reduce((s, p) => s + p.amount, 0),
        disc: (n(o.discountAmount) || pdisc) + ikram,
        h: hhmm(toMs(o.insertDate)),
        c: hhmm(toMs(o.updateDate)),
        ch: /take|gel|paket|delivery/i.test(String(o.orderType || "")) ? "Gel Al" : "Masa",
        note: [o.orderNote, o.waiterName ? "Kullanıcı: " + o.waiterName : "", cust ? "Müşteri: " + cust : "", o.tableName ? "Masa: " + o.tableName : ""]
          .map((x) => String(x || "").trim()).filter(Boolean).join(" · "),
        pays,
        // adisyondaki ürünler giriliş sırasıyla (laktozsuz süt gibi eklerin hangi içeceğe ait olduğunu bulmak için)
        items: (o.products || [])
          .filter((p: Any) => !p.cancelReason && !p.parentId)
          .map((p: Any, i: number) => ({ p, i, t: toMs(p.insertDate) }))
          .sort((a: Any, b: Any) => (isFinite(a.t) && isFinite(b.t) && a.t !== b.t ? a.t - b.t : a.i - b.i))
          .flatMap(({ p }: Any) => [
            { n: String(p.productName || "").trim(), q: n(p.quantity) || 1 },
            ...(p.features || []).map((f: Any) => ({ n: String(f.featureName || f.featureProductName || "").trim(), q: n(p.quantity) || 1 })),
          ]),
      };
    });
    const prod = new Map<string, Any>();
    const addLine = (name: string, cat: string, q: number, total: number, unit: number, disc: number) => {
      name = String(name || "").replace(/\s+/g, " ").trim();
      if (!name || !q) return;
      const k = name.toLocaleLowerCase("tr");
      const x = prod.get(k) || { name, cat, q: 0, total: 0, unit: 0, disc: 0 };
      x.q += q; x.total += total; x.disc += disc; x.unit = x.unit || unit;
      prod.set(k, x);
    };
    for (const o of day)
      for (const p of o.products || []) {
        if (p.cancelReason || p.parentId) continue; // iptal edilen satır ve menü içindeki alt ürünler
        const q = n(p.quantity);
        addLine(p.productName, String(p.groupName || ""), q, n(p.totalAmount), n(p.unitPrice), n(p.discountAmount));
        for (const f of p.features || []) addLine(f.featureName || f.featureProductName, "Seçenek", q, n(f.additionalPrice) * q, n(f.additionalPrice), 0);
      }

    const res: Any = { branch, date, orders: ham, products: [...prod.values()], fetched: orders.length };
    if (body?.probe) res.sample = orders[0] || null; // ilk denemede alan adlarını görmek için
    return out(res);
  } catch (e) {
    return out({ error: "server", message: String(e) }, 500);
  }
});
