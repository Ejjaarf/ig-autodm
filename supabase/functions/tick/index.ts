// Dipanggil pg_cron tiap 15 detik. Cadangan kalau webhook telat/nggak dikirim Meta.
// 1) Cari komen baru di post yang dipantau
// 2) Cek lead yang nunggu bales
// 3) Refresh token (khusus token Instagram Login)

import { createClient } from "npm:@supabase/supabase-js@2";
import * as ig from "../_shared/ig.ts";
import { DAY, SEVEN_DAYS } from "../_shared/logic.ts";
import * as E from "../_shared/engine.ts";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});

const MAX_NEW_PER_TICK = 20;
const MAX_PENDING_PER_TICK = 8;
const PENDING_TTL = 3 * DAY;
const TIME_BUDGET_MS = 12_000;

async function cronSecret(): Promise<string | undefined> {
  const { data } = await db.from("app_config").select("value").eq("key", "cron_secret").maybeSingle();
  return data?.value ?? Deno.env.get("CRON_SECRET");
}

Deno.serve(async (req) => {
  const secret = await cronSecret();
  if (!secret || req.headers.get("x-cron-secret") !== secret) {
    return new Response("forbidden", { status: 403 });
  }
  const { data: gotLock } = await db.rpc("try_tick_lock");
  if (!gotLock) return Response.json({ ok: true, skipped: "tick lain masih jalan" });
  try {
    return await runTick();
  } finally {
    await db.rpc("release_tick_lock");
  }
});

async function runTick(): Promise<Response> {
  const started = Date.now();
  const outOfTime = () => Date.now() - started > TIME_BUDGET_MS;
  const stats = E.newStats();

  const acct = await E.loadAccount(db);
  if (!acct) return Response.json({ ok: false, reason: "akun IG belum disimpan" });
  const { ctx } = acct;
  const style = await E.buttonStyle(db);

  if (ctx.host === "instagram") {
    const { data: a } = await db.from("ig_account").select("token_refreshed_at").maybeSingle();
    if (!a?.token_refreshed_at || Date.now() - new Date(a.token_refreshed_at).getTime() > 7 * DAY) {
      try {
        const r = await ig.refreshToken(ctx);
        ctx.token = r.access_token;
        await db.from("ig_account").update({
          access_token: ctx.token, token_refreshed_at: new Date().toISOString(),
          token_expires_at: new Date(Date.now() + r.expires_in * 1000).toISOString(),
        }).eq("id", 1);
        await E.log(db, "info", "Token IG di-refresh");
      } catch (e) {
        await E.log(db, "error", "Gagal refresh token IG", { message: String(e) });
      }
    }
  }

  const automations = await E.loadAutomations(db);
  const byId = new Map(automations.map((a) => [a.id, a]));

  // lead yang nyangkut di 'processing' (function mati di tengah) -> balikin
  await db.from("leads").update({ status: "dm_sent" }).eq("status", "processing")
    .lt("updated_at", new Date(Date.now() - 2 * 60_000).toISOString());

  try {
    const mediaIds = new Set(automations.filter((a) => a.media_id).map((a) => a.media_id!));
    if (automations.some((a) => a.media_id === null)) {
      for (const m of await ig.listMedia(ctx, 5)) {
        if (Date.now() - new Date(m.timestamp).getTime() < SEVEN_DAYS) mediaIds.add(m.id);
      }
    }
    let processed = 0;
    for (const mediaId of mediaIds) {
      if (outOfTime() || processed >= MAX_NEW_PER_TICK) break;
      let comments: ig.Comment[] = [];
      try {
        comments = await ig.listComments(ctx, mediaId);
      } catch (e) {
        await E.log(db, "error", `Gagal ambil komen media ${mediaId}`, { message: String(e) });
        continue;
      }
      comments.sort((x, y) => new Date(x.timestamp).getTime() - new Date(y.timestamp).getTime());
      for (const c of comments) {
        if (outOfTime() || processed >= MAX_NEW_PER_TICK) break;
        if (await E.ingestComment(db, ctx, acct.username, automations, mediaId, c, stats, style)) processed++;
      }
    }
  } catch (e) {
    stats.errors++;
    await E.log(db, "error", "Error di tahap komen baru", { message: String(e) });
  }

  if (!outOfTime()) {
    const { data: pending } = await db.from("leads").select("*")
      .in("status", ["dm_sent", "not_following"])
      .order("updated_at", { ascending: true })
      .limit(MAX_PENDING_PER_TICK);
    for (const lead of (pending ?? []) as E.Lead[]) {
      if (outOfTime()) break;
      const a = byId.get(lead.automation_id);
      if (!a || !lead.igsid) {
        await db.from("leads").update({ status: "expired", error: a ? "IGSID kosong" : "Automasi nonaktif/dihapus" }).eq("id", lead.id);
        continue;
      }
      if (lead.last_out_at && Date.now() - new Date(lead.last_out_at).getTime() > PENDING_TTL) {
        await db.from("leads").update({ status: "expired" }).eq("id", lead.id);
        continue;
      }
      try {
        await E.pollReply(db, ctx, a, lead, stats, style);
      } catch (e) {
        stats.errors++;
        await db.from("leads").update({ error: String(e).slice(0, 500) }).eq("id", lead.id);
      }
    }
  }

  if (stats.newLeads || stats.linksSent || stats.followPrompts || stats.errors) {
    await E.log(db, stats.errors ? "warn" : "info", "Tick selesai", stats);
  }
  return Response.json({ ok: true, ...stats, ms: Date.now() - started });
}
