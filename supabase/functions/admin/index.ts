// Endpoint buat dashboard (wajib login sebagai admin).
// Aksi: save_token, list_media, run_now

import { createClient } from "npm:@supabase/supabase-js@2";
import * as ig from "../_shared/ig.ts";

const URL_ = Deno.env.get("SUPABASE_URL")!;
const db = createClient(URL_, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

const cors = {
  "Access-Control-Allow-Origin": Deno.env.get("DASHBOARD_ORIGIN") ?? "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });

  // cek siapa yang manggil
  const jwt = req.headers.get("Authorization")?.replace("Bearer ", "");
  if (!jwt) return json({ error: "Belum login" }, 401);
  const { data: u } = await db.auth.getUser(jwt);
  const email = u.user?.email;
  if (!email) return json({ error: "Sesi nggak valid" }, 401);
  const { data: adm } = await db.from("app_admins").select("email").eq("email", email).maybeSingle();
  if (!adm) return json({ error: "Akun ini bukan admin" }, 403);

  const { action, ...p } = await req.json().catch(() => ({ action: "" }));

  try {
    if (action === "save_token") {
      const token = String(p.token ?? "").trim();
      if (!token) return json({ error: "Token kosong" }, 400);
      const me = await ig.getMe(token);
      // Coba langsung tuker ke long-lived via refresh (token dari dashboard Meta biasanya udah long-lived 60 hari)
      let finalToken = token;
      let expires: string | null = null;
      try {
        const r = await ig.refreshToken(token);
        finalToken = r.access_token;
        expires = new Date(Date.now() + r.expires_in * 1000).toISOString();
      } catch { /* token baru dibuat <24 jam belum bisa di-refresh, nggak apa-apa */ }
      await db.from("ig_account").upsert({
        id: 1, ig_user_id: me.user_id, username: me.username, access_token: finalToken,
        token_expires_at: expires, token_refreshed_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      });
      return json({ ok: true, username: me.username, ig_user_id: me.user_id });
    }

    const { data: acct } = await db.from("ig_account").select("*").maybeSingle();
    if (!acct) return json({ error: "Simpan token IG dulu di menu Pengaturan" }, 400);

    if (action === "list_media") {
      const media = await ig.listMedia(acct.access_token, acct.ig_user_id, Math.min(Number(p.limit) || 18, 50));
      return json({ media });
    }

    if (action === "run_now") {
      const r = await fetch(`${URL_}/functions/v1/tick`, {
        method: "POST",
        headers: { "x-cron-secret": (await db.from("app_config").select("value").eq("key", "cron_secret").maybeSingle()).data?.value ?? Deno.env.get("CRON_SECRET") ?? "", "Content-Type": "application/json" },
        body: "{}",
      });
      return json(await r.json().catch(() => ({ status: r.status })));
    }

    return json({ error: "Aksi nggak dikenal" }, 400);
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
});
