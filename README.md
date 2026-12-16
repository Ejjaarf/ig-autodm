# IG Auto-DM — ManyChat versi sendiri

Ada yang komen keyword di post @ejjaarf → komennya dibales publik → orangnya dapat DM dengan tombol → begitu dia tap, sistem ngecek dia udah follow atau belum → kalau udah, link dikirim; kalau belum, dia diminta follow dulu, terus tap "Udah follow ✅" → dicek ulang → link dikirim.

```
dashboard/   → web app (Vite + React), di-deploy ke Vercel
supabase/    → database + backend (edge functions + cron tiap 1 menit)
```

**Cara kerjanya:** Supabase ngecek komen baru tiap 1 menit (polling), jadi nggak butuh webhook atau App Review dari Meta. Delay-nya sekitar 1–2 menit dari komen sampai DM masuk.

---

## Yang harus disiapin

- Akun @ejjaarf harus **Business/Creator** dan **publik**.
- Di app Instagram: **Settings → Messages and story replies → Connected tools → Allow access to messages = ON**. Kalau ini mati, DM nggak bakal kekirim.
- Akun gratis di: Meta for Developers, Supabase, Vercel, GitHub.
- Satu akun IG kedua buat testing, yang **belum** follow @ejjaarf.

---

## Langkah 1 — Bikin Meta App (±15 menit)

1. Buka **developers.facebook.com → My Apps → Create App**.
2. Pilih use case **"Manage messaging & content on Instagram"**. Kalau ditanya, pilih tipe app **Business**. Nyambungin ke business portfolio PT. Suragja boleh, tapi nggak wajib.
3. Masuk ke app → menu **Instagram → API setup with Unified login** (dulu namanya *API setup with Instagram login*). **URL pengalihan** di bagian 1 nggak perlu diisi.
4. Bagian **1. Generate access tokens → Add account** → login pakai @ejjaarf → setujui semua izin (basic, messages, comments).
   **Kalau mentok di sini:**
   - *"Insufficient developer role"* → buka **App roles → Roles → Add People → Instagram Tester**, isi `ejjaarf`. Terus terima undangannya di Instagram (web: Settings → Apps and websites → **Tester invites** → Accept, atau buka `instagram.com/accounts/manage_access/`). Habis itu ulangi **Add account**.
   - Popup login nggak muncul atau langsung ketutup → izinkan popup buat developers.facebook.com, atau coba di jendela incognito.
   - Yang kelogin malah akun IG lain → logout dulu dari instagram.com di browser yang sama, terus ulangi.
   - Akun harus **publik** dan tipenya **Business/Creator**.
5. Klik **Generate token** di sebelah @ejjaarf, terus copy token-nya (diawali `EAA…` untuk Unified login, atau `IGAA…` untuk Instagram login — dua-duanya didukung). Token ini **jangan dikirim ke siapa pun**, termasuk ke chat. Nanti cuma lo tempel di dashboard.
6. Bagian webhooks **dilewati aja**. App ini nggak pakai webhook.
7. **App settings → Basic**: isi
   - Privacy Policy URL: `https://ig-autodm-teal.vercel.app/privacy.html` (halamannya udah ada di project ini)
   - User data deletion: pilih "Data deletion instructions URL", isi URL yang sama
   - App icon dan category
8. **Mode Live**: setelah langkah 7 lengkap, ubah toggle di atas dari *Development* ke **Live**. Di mode Development, Meta biasanya cuma ngizinin interaksi sama akun yang punya role di app. Akun testing lo tetap bisa dipakai kalau lo tambahin sebagai Instagram Tester (App roles → Roles), tapi audiens umum butuh mode Live. App ini cuma ngelayanin akun lo sendiri, jadi Standard Access udah cukup, **tanpa App Review**.

> Kalau Meta minta Business Verification pas mau Live, pakai data PT. Suragja Digital Studio.

---

## Langkah 2 — Supabase ✅ (udah dikerjain)

Project **ig-autodm** (`fharqxrkwmozdmznzsje`, Singapore) udah jadi dan terpisah dari project Boncos Fix Kit:
- Tabel, RLS, dan admin `arfejja@gmail.com` udah terpasang (`supabase/migrations/0001` + `0002`).
- Edge function `tick` & `admin` udah di-deploy.
- Cron jalan tiap menit. Secret-nya di-generate otomatis di database (tabel `app_config`), jadi nggak perlu di-set manual.

Yang **masih harus lo kerjain sendiri** di dashboard Supabase:
1. **Authentication → Users → Add user → Create new user**: email `arfejja@gmail.com` + password lo sendiri, centang *Auto confirm user*.
2. **Authentication → Sign In / Providers**: matiin **Allow new users to sign up**. Ini aman karena project-nya terpisah dari BFK.

Kalau nanti kode function diubah, deploy ulang pakai Supabase CLI:
```bash
supabase link --project-ref fharqxrkwmozdmznzsje
supabase functions deploy tick --no-verify-jwt
supabase functions deploy admin --no-verify-jwt
```

---

## Langkah 3 — Dashboard di Vercel ✅ (udah dikerjain)

- Live di **https://ig-autodm-teal.vercel.app** (project `ig-autodm`, team *arf project*).
- Environment variable `VITE_SUPABASE_URL` & `VITE_SUPABASE_ANON_KEY` udah keisi.
- Halaman privacy buat Meta: https://ig-autodm-teal.vercel.app/privacy.html
- Root directory project Vercel = folder `dashboard`. Kalau repo GitHub udah disambungin, tiap push ke `main` bakal otomatis deploy ulang.

---

## Langkah 4 — Nyalain & tes

1. Buka dashboard → login → **Pengaturan** → tempel token dari Langkah 1 → **Simpan token**. Harusnya muncul "Tersambung ke @ejjaarf".
2. **Automasi → + Automasi baru** → pilih post, isi keyword (misal `BONCOS`), cek teks DM, ganti link di *Pesan link* → Simpan.
3. Pakai akun testing (belum follow) → komen `boncos` di post itu.
4. Tunggu 1–2 menit, atau klik **Pengaturan → Jalankan pengecekan sekarang**.
5. Cek urutannya: komen dibales → DM masuk + tombol → tap tombol → dapat pesan "follow dulu" → follow @ejjaarf → tap "Udah follow ✅" → tunggu ±1 menit → link masuk.
6. Kalau ada yang macet, buka tab **Log**: status tiap komen plus pesan error dari Meta ada di situ.

---

## Aturan Instagram yang dipatuhi sistem ini

| Aturan | Dampaknya |
|---|---|
| DM ke komentator cuma boleh **1 kali** dan maksimal **7 hari** setelah komen | Komen yang lebih tua dari 7 hari dilewati |
| Status follow & pesan lanjutan baru bisa setelah orangnya **bales/tap** | Makanya DM pertama selalu ada tombol |
| Pesan lanjutan harus dalam **24 jam** sejak orangnya bales terakhir | Lead yang nggak bales 3 hari otomatis jadi *Kedaluwarsa* |
| 1 pesan maksimal 1000 byte, tombol maksimal 20 karakter | Teks dipotong otomatis di ±950 karakter |

Pengaman tambahan:
- Komen yang masuk **sebelum** automasi dibuat nggak diproses, jadi nggak ada blast ke komen lama.
- 1 orang cuma diproses 1x per automasi, walaupun dia komen berkali-kali.
- Maksimal 20 komen baru per menit.
- Kalau Meta nolak tombol di DM pertama, sistem otomatis ganti ke teks "Bales LINK ya". Balasan apa pun tetap dianggap lanjut.

## Risiko yang perlu lo tahu

- **Delay 1–2 menit.** Konsekuensi dari polling tanpa App Review. Kalau nanti mau instan, perlu webhook, dan untuk komen Meta mensyaratkan Advanced Access (App Review).
- **Status follow kadang telat.** Kalau orang baru aja follow, API Meta kadang masih ngasih status lama. Tombol "Udah follow ✅" bisa dicoba lagi sampai batas cek ulang (default 3x).
- **Volume.** Akun yang tiba-tiba kirim ratusan DM per hari bisa ditandai Instagram. Mulai dari 1–2 post dulu.
- **Token.** Di-refresh otomatis tiap 7 hari, berlaku 60 hari. Kalau Supabase mati lebih dari 60 hari, generate token baru dan simpan ulang di Pengaturan.
- **Rate limit API.** Tiap post yang dipantau = 1–2 panggilan per menit. Pantau maksimal ±10 post aktif sekaligus. Matiin automasi post lama yang udah lewat 7 hari.
