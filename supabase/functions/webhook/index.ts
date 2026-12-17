// Webhook dari Meta (objek Instagram): komen baru, pesan DM, dan tap tombol (postback).
// GET  -> verifikasi langganan (hub.challenge)
// POST -> event; signature dicek pakai META_APP_SECRET

import { createClient } from "npm:@supabase/supabase-js@2";
import * as ig from "../_shared/ig.ts";
import * as E from "../_shared/engine.ts";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});

async function cfg(key: string): Promise<string | undefined> {
  const { data } = await db.from("app_config").select("value").eq("key", key).maybeSingle();
  return data?.value;
}

async function validSignature(raw: string, header: string | null): Promise<boolean> {
  const secret = Deno.env.get("META_APP_SECRET");
  if (!secret || !header?.startsWith("sha256=")) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(raw)));
  const hex = Array.from(sig).map((b) => b.toString(16).padStart(2, "0")).join("");
  const given = header.slice(7);
  if (given.length !== hex.length) return false;
  let diff = 0;
  for (let i = 0; i < hex.length; i++) diff |= hex.charCodeAt(i) ^ given.charCodeAt(i);
  return diff === 0;
}

Deno.serve(async (req) => {
  const url = new URL(req.url);

  if (req.method === "GET") {
    const mode = url.searchParams.get("hub.mode");
    const token = url.searchParams.get("hub.verify_token");
    const challenge = url.searchParams.get("hub.challenge") ?? "";
    if (mode === "subscribe" && token && token === (await cfg("webhook_verify_token"))) {
      await E.log(db, "info", "Webhook diverifikasi Meta");
      return new Response(challenge, { status: 200 });
    }
    return new Response("forbidden", { status: 403 });
  }

  if (req.method !== "POST") return new Response("ok");

  const raw = await req.text();
  if (!(await validSignature(raw, req.headers.get("x-hub-signature-256")))) {
    await E.log(db, "warn", "Webhook ditolak: signature nggak valid atau META_APP_SECRET belum diisi");
    return new Response("bad signature", { status: 401 });
  }

  // deno-lint-ignore no-explicit-any
  let body: any;
  try { body = JSON.parse(raw); } catch { return new Response("bad json", { status: 400 }); }

  const { data: ev } = await db.from("webhook_events").insert({ body }).select("id").single();
  const stats = E.newStats();
  let note = "";
  try {
    note = await handle(body, stats);
    await db.from("webhook_events").update({ processed: true, note }).eq("id", ev?.id);
  } catch (e) {
    await db.from("webhook_events").update({ processed: false, note: String(e).slice(0, 500) }).eq("id", ev?.id);
    await E.log(db, "error", "Webhook gagal diproses", { message: String(e) });
  }
  if (stats.newLeads || stats.linksSent || stats.followPrompts || stats.errors) {
    await E.log(db, stats.errors ? "warn" : "info", "Webhook diproses", stats);
  }
  return new Response("EVENT_RECEIVED", { status: 200 });
});

// deno-lint-ignore no-explicit-any
async function handle(body: any, stats: E.Stats): Promise<string> {
  const acct = await E.loadAccount(db);
  if (!acct) return "akun IG belum disimpan";
  const { ctx } = acct;
  const style = await E.buttonStyle(db);
  const automations = await E.loadAutomations(db);
  const notes: string[] = [];

  for (const entry of body.entry ?? []) {
    // ---- komen baru ----
    for (const ch of entry.changes ?? []) {
      if (ch.field !== "comments" || !ch.value?.id) continue;
      const v = ch.value;
      if (v.parent_id) { notes.push("balasan komen, dilewati"); continue; }
      const mediaId = v.media?.id;
      if (!mediaId) { notes.push("komen tanpa media id"); continue; }
      const c: ig.Comment = {
        id: v.id,
        text: v.text ?? "",
        timestamp: new Date().toISOString(),
        from: v.from ? { id: v.from.id, username: v.from.username } : undefined,
        username: v.from?.username,
      };
      const ok = await E.ingestComment(db, ctx, acct.username, automations, mediaId, c, stats, style);
      notes.push(ok ? `komen ${v.id} diproses` : `komen ${v.id} nggak cocok/udah diproses`);
    }

    // ---- DM / tap tombol ----
    for (const m of entry.messaging ?? []) {
      if (m.message?.is_echo) continue; // pesan dari kita sendiri
      const igsid: string | undefined = m.sender?.id;
      if (!igsid || igsid === ctx.igId || igsid === ctx.msgNode) continue;
      const payload: string = m.postback?.payload ?? m.message?.quick_reply?.payload ?? "";
      if (!m.postback && !m.message) continue;

      let lead: E.Lead | null = null;
      const pid = payload.match(/^(?:GET_LINK|CHECK_FOLLOW):([0-9a-f-]{36})$/)?.[1];
      if (pid) {
        const { data } = await db.from("leads").select("*").eq("id", pid).maybeSingle();
        lead = data as E.Lead | null;
      }
      if (!lead) {
        const { data } = await db.from("leads").select("*").eq("igsid", igsid)
          .in("status", ["dm_sent", "not_following"]).order("last_out_at", { ascending: false }).limit(1);
        lead = (data?.[0] as E.Lead) ?? null;
      }
      if (!lead || !["dm_sent", "not_following"].includes(lead.status)) { notes.push("DM tanpa lead aktif"); continue; }
      const a = automations.find((x) => x.id === lead!.automation_id);
      if (!a) { notes.push("automasi nonaktif"); continue; }
      if (!lead.igsid) await db.from("leads").update({ igsid }).eq("id", lead.id);
      const at = m.timestamp ? new Date(Number(m.timestamp)).toISOString() : new Date().toISOString();
      await E.handleUserReply(db, ctx, a, { ...lead, igsid: lead.igsid ?? igsid }, at, stats, style);
      notes.push(`balasan dari lead ${lead.id} diproses`);
    }
  }
  return notes.join("; ") || "nggak ada event yang relevan";
}
