# LADİN ERP

Kafe işletmesi için ERP: gün sonu, mal kabul, sayım, fire, reçete maliyeti, personel, raporlar.

- **Uygulama:** `index.html`, tek dosya. Telefonda ana ekrana eklenince uygulama gibi açılır.
  - `manifest.webmanifest`, `sw.js` ve ikonlar bunun için var.
- **Veri ve giriş:** Supabase.
  - Tablolar: `ladin_docs` ve `ladin_members`. Kurulum betiği: `supabase.sql`.
  - Sisteme sadece `ladin_members` tablosundaki e-postalar girebilir.
  - Sahip bu listeyi uygulamada Ayarlar → Kullanıcılar bölümünden yönetir.
- **Yayın:** GitHub Pages. Dosyayı güncellemek siteyi de günceller.
- **Supabase adresi ve herkese açık (publishable) anahtar:** `index.html` içinde, `CFG` satırında.
- **Fotoğraftan okuma (fiş, irsaliye, fatura, sayım formu):** Supabase Edge Function `ladin-ocr` (`supabase/functions/ladin-ocr/index.ts`).
  - Gizli anahtar: `ANTHROPIC_API_KEY` (Supabase → Edge Functions → Secrets). JWT doğrulaması kapalı; üyelik kontrolünü fonksiyon kendisi yapar.
