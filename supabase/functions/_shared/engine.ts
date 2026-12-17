// Logika automasi yang dipakai bareng oleh `tick` (polling) dan `webhook` (real-time).
// deno-lint-ignore-file no-explicit-any
import * as ig from "./ig.ts";
import { fill, pickAutomation, pickRandom, SEVEN_DAYS } from "./logic.ts";

export type Automation = {
  id: string; name: string; media_id: string | null; keywords: string[];
  match_mode: "contains" | "exact"; public_replies: string[]; dm_opening: string;
  dm_button_label: string; require_follow: boolean; follow_prompt: string;
  follow_button_label: string; link_message: string; max_follow_checks: number; created_at: string;
};
export type Lead = {
  id: string; automation_id: string; media_id: string; comment_id: string; comment_text: string | null;
  commenter_id: string | null; commenter_username: string | null; igsid: string | null; status: string;
  public_reply_sent: boolean; follow_checks: number; last_out_at: string | null; last_in_at: string | null;
};
export type Stats = Record<string, number>;
export type ButtonStyle = "quick" | "template";
// deno-lint-ignore no-explicit-any
export type DB = any;

export const newStats = (): Stats => ({ newLeads: 0, dmsOpened: 0, linksSent: 0, followPrompts: 0, errors: 0 });

export async function log(db: DB, level: string, message: string, detail?: unknown) {
  await db.from("run_log").insert({ level, message, detail: detail ?? null });
}

export async function loadAccount(db: DB): Promise<{ ctx: ig.Ctx; username: string } | null> {
  const { data: acct } = await db.from("ig_account").select("*").maybeSingle();
  if (!acct) return null;
  return {
    username: acct.username,
    ctx: {
      token: acct.access_token,
      host: (acct.api_host ?? "instagram") as ig.Host,
      igId: acct.ig_user_id,
      msgNode: acct.msg_node ?? acct.ig_user_id,
    },
  };
}

export async function loadAutomations(db: DB): Promise<Automation[]> {
  const { data } = await db.from("automations").select("*").eq("active", true);
  return (data ?? []) as Automation[];
}

export async function buttonStyle(db: DB): Promise<ButtonStyle> {
  const { data } = await db.from("app_config").select("value").eq("key", "button_style").maybeSingle();
  return data?.value === "template" ? "template" : "quick";
}

/** Bikin pesan dengan 1 tombol, sesuai gaya yang dipilih. */
function withButton(text: string, title: string, payload: string, style: ButtonStyle): ig.OutMessage {
  const t = title.slice(0, 20);
  if (style === "template") {
    return {
      attachment: {
        type: "template",
        payload: { template_type: "button", text: text.slice(0, 640), buttons: [{ type: "postback", title: t, payload }] },
      },
    };
  }
  return { text, quick_replies: [{ content_type: "text", title: t, payload }] };
}

// ---------- komen baru ----------

/** Proses satu komen. Return true kalau jadi lead baru. Aman dipanggil dobel (comment_id unik). */
export async function ingestComment(
  db: DB, ctx: ig.Ctx, ownUsername: string, automations: Automation[], mediaId: string,
  c: ig.Comment, stats: Stats, style: ButtonStyle,
): Promise<boolean> {
  if (c.from?.id === ctx.igId || c.from?.id === ctx.msgNode || (c.from?.username ?? c.username) === ownUsername) return false;
  if (Date.now() - new Date(c.timestamp).getTime() > SEVEN_DAYS) return false;
  const a = pickAutomation(automations, mediaId, c.text ?? "", new Date(c.timestamp));
  if (!a) return false;

  const { data: seen } = await db.from("leads").select("id").eq("comment_id", c.id).maybeSingle();
  if (seen) return false;

  const username = c.from?.username ?? c.username ?? "";
  const commenterId = c.from?.id ?? null;

  if (commenterId) {
    const { count } = await db.from("leads").select("id", { count: "exact", head: true })
      .eq("automation_id", a.id).eq("commenter_id", commenterId).neq("status", "skipped");
    if ((count ?? 0) > 0) {
      await db.from("leads").insert({
        automation_id: a.id, media_id: mediaId, comment_id: c.id, comment_text: c.text,
        comment_at: c.timestamp, commenter_id: commenterId, commenter_username: username,
        status: "skipped", error: "Orang ini udah pernah diproses di automasi ini",
      });
      return false;
    }
  }

  const { data: lead, error } = await db.from("leads").insert({
    automation_id: a.id, media_id: mediaId, comment_id: c.id, comment_text: c.text,
    comment_at: c.timestamp, commenter_id: commenterId, commenter_username: username, status: "new",
  }).select().single();
  if (error || !lead) return false; // udah diambil proses lain
  stats.newLeads++;
  await openConversation(db, ctx, a, lead as Lead, stats, style);
  return true;
}

async function openConversation(db: DB, ctx: ig.Ctx, a: Automation, lead: Lead, stats: Stats, style: ButtonStyle) {
  const vars = { username: lead.commenter_username ?? "" };
  let publicOk = false;

  const pub = pickRandom(a.public_replies.filter((s) => s.trim()));
  if (pub) {
    try {
      await ig.replyToComment(ctx, lead.comment_id, fill(pub, vars));
      publicOk = true;
    } catch (e) {
      await log(db, "warn", "Gagal bales komen publik", { comment: lead.comment_id, message: String(e) });
    }
  }

  const text = fill(a.dm_opening, vars);
  const payload = `GET_LINK:${lead.id}`;
  // Coba berurutan: gaya pilihan -> quick reply -> teks biasa
  const attempts: ig.OutMessage[] = [withButton(text, a.dm_button_label, payload, style)];
  if (style === "template") attempts.push(withButton(text, a.dm_button_label, payload, "quick"));
  attempts.push({ text: fill(`${a.dm_opening}\n\nBales "LINK" ya biar langsung aku kirim 👇`, vars) });

  let lastErr: unknown;
  for (const msg of attempts) {
    try {
      const r = await ig.sendPrivateReply(ctx, lead.comment_id, msg);
      await db.from("leads").update({
        status: "dm_sent", igsid: r.recipient_id, public_reply_sent: publicOk,
        last_out_at: new Date().toISOString(), error: null,
      }).eq("id", lead.id);
      stats.dmsOpened++;
      return;
    } catch (e) {
      lastErr = e;
      if (!(e instanceof ig.IgError && e.status === 400)) break; // error selain format pesan: jangan coba lagi
    }
  }
  stats.errors++;
  await db.from("leads").update({ status: "error", public_reply_sent: publicOk, error: String(lastErr).slice(0, 500) }).eq("id", lead.id);
}

// ---------- user bales / tap tombol ----------

/** Ambil hak proses lead secara atomik supaya webhook & tick nggak dobel kirim. */
async function claim(db: DB, lead: Lead): Promise<boolean> {
  const { data } = await db.from("leads").update({ status: "processing" })
    .eq("id", lead.id).in("status", ["dm_sent", "not_following"]).select("id");
  return (data ?? []).length === 1;
}

/** Dipanggil saat user udah bales/tap. Cek follow -> kirim link atau minta follow. */
export async function handleUserReply(
  db: DB, ctx: ig.Ctx, a: Automation, lead: Lead, replyAt: string, stats: Stats, style: ButtonStyle,
) {
  if (!(await claim(db, lead))) return; // udah diproses proses lain
  const prev = lead.status;
  try {
    const nowIso = new Date().toISOString();
    const vars = { username: lead.commenter_username ?? "" };
    let follows = true;
    if (a.require_follow) {
      const p = await ig.getProfile(ctx, lead.igsid!);
      follows = p.is_user_follow_business === true;
    }

    if (follows) {
      await ig.sendDm(ctx, lead.igsid!, { text: fill(a.link_message, vars) });
      await db.from("leads").update({ status: "link_sent", last_in_at: replyAt, last_out_at: nowIso, error: null }).eq("id", lead.id);
      stats.linksSent++;
      return;
    }

    const checks = lead.follow_checks + 1;
    if (checks > a.max_follow_checks) {
      await db.from("leads").update({ status: "expired", follow_checks: checks, last_in_at: replyAt, error: "Batas cek follow habis" }).eq("id", lead.id);
      return;
    }
    const payload = `CHECK_FOLLOW:${lead.id}`;
    try {
      await ig.sendDm(ctx, lead.igsid!, withButton(fill(a.follow_prompt, vars), a.follow_button_label, payload, style));
    } catch (e) {
      if (style === "template" && e instanceof ig.IgError && e.status === 400) {
        await ig.sendDm(ctx, lead.igsid!, withButton(fill(a.follow_prompt, vars), a.follow_button_label, payload, "quick"));
      } else throw e;
    }
    await db.from("leads").update({
      status: "not_following", follow_checks: checks, last_in_at: replyAt, last_out_at: nowIso, error: null,
    }).eq("id", lead.id);
    stats.followPrompts++;
  } catch (e) {
    stats.errors++;
    await db.from("leads").update({ status: prev, error: String(e).slice(0, 500) }).eq("id", lead.id);
  }
}

/** Polling: cek apakah user udah bales sejak DM terakhir. */
export async function pollReply(db: DB, ctx: ig.Ctx, a: Automation, lead: Lead, stats: Stats, style: ButtonStyle) {
  const msgs = await ig.latestMessagesWith(ctx, lead.igsid!);
  const since = new Date(lead.last_out_at ?? 0).getTime();
  const reply = msgs.find((m) =>
    m.from?.id && m.from.id !== ctx.igId && m.from.id !== ctx.msgNode && new Date(m.created_time).getTime() > since
  );
  if (!reply) {
    await db.from("leads").update({ error: null }).eq("id", lead.id); // geser antrean round-robin
    return;
  }
  await handleUserReply(db, ctx, a, lead, reply.created_time, stats, style);
}
