// Dipanggil pg_cron tiap 1 menit.
// 1) Cari komen baru yang cocok keyword -> bales komen publik + kirim DM pembuka (private reply)
// 2) Cek lead yang lagi nunggu -> kalau user udah bales/tap tombol: cek follow -> kirim link / minta follow
// 3) Refresh token IG tiap ~7 hari

import { createClient } from "npm:@supabase/supabase-js@2";
import * as ig from "../_shared/ig.ts";
import { DAY, fill, pickAutomation, pickRandom, SEVEN_DAYS } from "../_shared/logic.ts";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});

const MAX_NEW_PER_TICK = 20;      // jaga-jaga biar nggak nge-blast
const MAX_PENDING_PER_TICK = 8;   // dicek tiap 15 detik, jadi cukup sedikit per putaran
const PENDING_TTL = 3 * DAY;      // lead yang nggak bales 3 hari -> expired
const TIME_BUDGET_MS = 12_000;    // cron jalan tiap 15 detik

type Automation = {
  id: string; name: string; media_id: string | null; keywords: string[];
  match_mode: "contains" | "exact"; public_replies: string[]; dm_opening: string;
  dm_button_label: string; require_follow: boolean; follow_prompt: string;
  follow_button_label: string; link_message: string; max_follow_checks: number; created_at: string;
};
type Lead = {
  id: string; automation_id: string; media_id: string; comment_id: string; comment_text: string | null;
  commenter_id: string | null; commenter_username: string | null; igsid: string | null; status: string;
  public_reply_sent: boolean; follow_checks: number; last_out_at: string | null; last_in_at: string | null;
};

async function log(level: string, message: string, detail?: unknown) {
  await db.from("run_log").insert({ level, message, detail: detail ?? null });
}

async function cronSecret(): Promise<string | undefined> {
  const { data } = await db.from("app_config").select("value").eq("key", "cron_secret").maybeSingle();
  return data?.value ?? Deno.env.get("CRON_SECRET");
}

Deno.serve(async (req) => {
  const secret = await cronSecret();
  if (!secret || req.headers.get("x-cron-secret") !== secret) {
    return new Response("forbidden", { status: 403 });
  }
  // cegah 2 tick jalan barengan (biar nggak ada DM dobel)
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
  const stats = { newLeads: 0, dmsOpened: 0, linksSent: 0, followPrompts: 0, errors: 0 };

  const { data: acct } = await db.from("ig_account").select("*").maybeSingle();
  if (!acct) return Response.json({ ok: false, reason: "akun IG belum disimpan" });
  const ctx: ig.Ctx = {
    token: acct.access_token,
    host: (acct.api_host ?? "instagram") as ig.Host,
    igId: acct.ig_user_id,
    msgNode: acct.msg_node ?? acct.ig_user_id,
  };
  const me: string = acct.ig_user_id;

  // --- 3) refresh token (khusus token Instagram Login) kalau udah > 7 hari
  if (ctx.host === "instagram" && (!acct.token_refreshed_at || Date.now() - new Date(acct.token_refreshed_at).getTime() > 7 * DAY)) {
    try {
      const r = await ig.refreshToken(ctx);
      ctx.token = r.access_token;
      await db.from("ig_account").update({
        access_token: ctx.token,
        token_refreshed_at: new Date().toISOString(),
        token_expires_at: new Date(Date.now() + r.expires_in * 1000).toISOString(),
      }).eq("id", 1);
      await log("info", "Token IG di-refresh");
    } catch (e) {
      await log("error", "Gagal refresh token IG", { message: String(e) });
    }
  }

  const { data: autos } = await db.from("automations").select("*").eq("active", true);
  const automations = (autos ?? []) as Automation[];
  const byId = new Map(automations.map((a) => [a.id, a]));

  // ---------- 1) komen baru ----------
  try {
    const mediaIds = new Set(automations.filter((a) => a.media_id).map((a) => a.media_id!));
    if (automations.some((a) => a.media_id === null)) {
      const recent = await ig.listMedia(ctx, 5);
      for (const m of recent) {
        if (Date.now() - new Date(m.timestamp).getTime() < SEVEN_DAYS) mediaIds.add(m.id);
      }
    }

    const fresh: { a: Automation; media: string; c: ig.Comment }[] = [];
    for (const mediaId of mediaIds) {
      if (outOfTime()) break;
      let comments: ig.Comment[] = [];
      try {
        comments = await ig.listComments(ctx, mediaId);
      } catch (e) {
        await log("error", `Gagal ambil komen media ${mediaId}`, { message: String(e) });
        continue;
      }
      const candidates = comments.filter((c) =>
        c.from?.id !== me && c.username !== acct.username &&
        Date.now() - new Date(c.timestamp).getTime() < SEVEN_DAYS
      );
      if (!candidates.length) continue;
      const { data: seen } = await db.from("leads").select("comment_id")
        .in("comment_id", candidates.map((c) => c.id));
      const seenSet = new Set((seen ?? []).map((r) => r.comment_id));
      for (const c of candidates) {
        if (seenSet.has(c.id)) continue;
        const a = pickAutomation(automations, mediaId, c.text ?? "", new Date(c.timestamp));
        if (a) fresh.push({ a, media: mediaId, c });
      }
    }

    // proses dari yang paling lama dulu
    fresh.sort((x, y) => new Date(x.c.timestamp).getTime() - new Date(y.c.timestamp).getTime());
    for (const { a, media, c } of fresh.slice(0, MAX_NEW_PER_TICK)) {
      if (outOfTime()) break;
      const username = c.from?.username ?? c.username ?? "";
      const commenterId = c.from?.id ?? null;

      // 1 orang cuma sekali per automasi
      if (commenterId) {
        const { count } = await db.from("leads").select("id", { count: "exact", head: true })
          .eq("automation_id", a.id).eq("commenter_id", commenterId).neq("status", "skipped");
        if ((count ?? 0) > 0) {
          await db.from("leads").insert({
            automation_id: a.id, media_id: media, comment_id: c.id, comment_text: c.text,
            comment_at: c.timestamp, commenter_id: commenterId, commenter_username: username,
            status: "skipped", error: "Orang ini udah pernah diproses di automasi ini",
          });
          continue;
        }
      }

      const { data: lead, error: insErr } = await db.from("leads").insert({
        automation_id: a.id, media_id: media, comment_id: c.id, comment_text: c.text,
        comment_at: c.timestamp, commenter_id: commenterId, commenter_username: username, status: "new",
      }).select().single();
      if (insErr || !lead) continue; // kemungkinan race / duplikat
      stats.newLeads++;
      await openConversation(a, lead as Lead, ctx, stats);
    }
  } catch (e) {
    stats.errors++;
    await log("error", "Error di tahap komen baru", { message: String(e) });
  }

  // ---------- 2) lead yang nunggu bales ----------
  if (!outOfTime()) {
    const { data: pending } = await db.from("leads").select("*")
      .in("status", ["dm_sent", "not_following"])
      .order("updated_at", { ascending: true })
      .limit(MAX_PENDING_PER_TICK);
    for (const lead of (pending ?? []) as Lead[]) {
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
        await checkReply(a, lead, ctx, stats);
      } catch (e) {
        stats.errors++;
        await db.from("leads").update({ error: String(e).slice(0, 500) }).eq("id", lead.id); // touch updated_at -> round robin
      }
    }
  }

  if (stats.newLeads || stats.linksSent || stats.followPrompts || stats.errors) {
    await log(stats.errors ? "warn" : "info", "Tick selesai", stats);
  }
  return Response.json({ ok: true, ...stats, ms: Date.now() - started });
}

async function openConversation(a: Automation, lead: Lead, ctx: ig.Ctx, stats: Record<string, number>) {
  const vars = { username: lead.commenter_username ?? "" };
  let publicOk = false;

  // balas komen publik (variasi acak)
  const pub = pickRandom(a.public_replies.filter((s) => s.trim()));
  if (pub) {
    try {
      await ig.replyToComment(ctx, lead.comment_id, fill(pub, vars));
      publicOk = true;
    } catch (e) {
      await log("warn", "Gagal bales komen publik", { comment: lead.comment_id, message: String(e) });
    }
  }

  // DM pembuka + tombol. Kalau Meta nolak quick reply, kirim teks biasa dengan instruksi bales.
  const text = fill(a.dm_opening, vars);
  const quick: ig.QuickReply[] = [{ content_type: "text", title: a.dm_button_label.slice(0, 20), payload: `GET_LINK:${lead.id}` }];
  try {
    let r;
    try {
      r = await ig.sendPrivateReply(ctx, lead.comment_id, { text, quick_replies: quick });
    } catch (e) {
      if (e instanceof ig.IgError && e.status === 400 && /quick|reply|param/i.test(e.message)) {
        r = await ig.sendPrivateReply(ctx, lead.comment_id, {
          text: fill(`${a.dm_opening}\n\nBales "LINK" ya biar langsung aku kirim 👇`, vars),
        });
      } else throw e;
    }
    await db.from("leads").update({
      status: "dm_sent", igsid: r.recipient_id, public_reply_sent: publicOk,
      last_out_at: new Date().toISOString(), error: null,
    }).eq("id", lead.id);
    stats.dmsOpened++;
  } catch (e) {
    stats.errors++;
    await db.from("leads").update({ status: "error", public_reply_sent: publicOk, error: String(e).slice(0, 500) }).eq("id", lead.id);
  }
}

async function checkReply(a: Automation, lead: Lead, ctx: ig.Ctx, stats: Record<string, number>) {
  const me = ctx.igId;
  const msgs = await ig.latestMessagesWith(ctx, lead.igsid!);
  const since = new Date(lead.last_out_at ?? 0).getTime();
  const reply = msgs.find((m) => m.from?.id && m.from.id !== me && m.from.id !== ctx.msgNode && new Date(m.created_time).getTime() > since);
  if (!reply) {
    await db.from("leads").update({ error: null }).eq("id", lead.id); // touch -> round robin
    return;
  }

  const nowIso = new Date().toISOString();
  const vars = { username: lead.commenter_username ?? "" };
  let follows = true;
  if (a.require_follow) {
    const p = await ig.getProfile(ctx, lead.igsid!);
    follows = p.is_user_follow_business === true;
  }

  if (follows) {
    await ig.sendDm(ctx, lead.igsid!, { text: fill(a.link_message, vars) });
    await db.from("leads").update({ status: "link_sent", last_in_at: reply.created_time, last_out_at: nowIso, error: null }).eq("id", lead.id);
    stats.linksSent++;
    return;
  }

  const checks = lead.follow_checks + 1;
  if (checks > a.max_follow_checks) {
    await db.from("leads").update({ status: "expired", follow_checks: checks, last_in_at: reply.created_time, error: "Batas cek follow habis" }).eq("id", lead.id);
    return;
  }
  await ig.sendDm(ctx, lead.igsid!, {
    text: fill(a.follow_prompt, vars),
    quick_replies: [{ content_type: "text", title: a.follow_button_label.slice(0, 20), payload: `CHECK_FOLLOW:${lead.id}` }],
  });
  await db.from("leads").update({
    status: "not_following", follow_checks: checks, last_in_at: reply.created_time, last_out_at: nowIso, error: null,
  }).eq("id", lead.id);
  stats.followPrompts++;
}
