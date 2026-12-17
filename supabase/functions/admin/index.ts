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
      const r = await ig.resolveAccount(token);
      await db.from("ig_account").upsert({
        id: 1, ig_user_id: r.igId, username: r.username, access_token: r.token,
        api_host: r.host, msg_node: r.msgNode,
        token_expires_at: r.expiresAt, token_refreshed_at: new Date().toISOString(), updated_at: new Date().toISOString(),
      });
      const test = await ig.selfTest(r);
      await db.from("run_log").insert({ level: "info", message: "Token disimpan", detail: { mode: r.mode, host: r.host, username: r.username, test } });
      return json({ ok: true, username: r.username, ig_user_id: r.igId, mode: r.mode, test });
    }

    const { data: acct } = await db.from("ig_account").select("*").maybeSingle();
    if (!acct) return json({ error: "Simpan token IG dulu di menu Pengaturan" }, 400);
    const ctx: ig.Ctx = {
      token: acct.access_token, host: (acct.api_host ?? "instagram") as ig.Host,
      igId: acct.ig_user_id, msgNode: acct.msg_node ?? acct.ig_user_id,
    };

    if (action === "list_media") {
      const media = await ig.listMedia(ctx, Math.min(Number(p.limit) || 18, 50));
      return json({ media });
    }

    if (action === "self_test") {
      return json({ test: await ig.selfTest(ctx) });
    }

    if (action === "subscribe_webhook") {
      // deno-lint-ignore no-explicit-any
      const r: any = await ig.subscribeApp(ctx, ["comments", "messages", "messaging_postbacks"]);
      await db.from("run_log").insert({ level: "info", message: "Akun IG di-subscribe ke webhook", detail: r });
      return json({ ok: true, result: r });
    }

    if (action === "set_button_style") {
      const style = p.style === "template" ? "template" : "quick";
      await db.from("app_config").upsert({ key: "button_style", value: style });
      return json({ ok: true, style });
    }

    if (action === "webhook_status") {
      const { data: last } = await db.from("webhook_events").select("at, processed, note").order("at", { ascending: false }).limit(5);
      const { data: st } = await db.from("app_config").select("value").eq("key", "button_style").maybeSingle();
      const { data: vt } = await db.from("app_config").select("value").eq("key", "webhook_verify_token").maybeSingle();
      return json({
        last: last ?? [], button_style: st?.value ?? "quick", secret_set: Boolean(Deno.env.get("META_APP_SECRET")),
        callback_url: `${URL_}/functions/v1/webhook`, verify_token: vt?.value ?? "",
      });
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
    const message = e instanceof Error ? e.message : String(e);
    await db.from("run_log").insert({ level: "error", message: `Admin ${action} gagal`, detail: { message } });
    return json({ error: message }, 500);
  }
});
