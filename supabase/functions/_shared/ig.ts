// Pembungkus Instagram API. Mendukung 2 jenis token:
//  - IGAA… (Instagram Login)            -> graph.instagram.com, node pesan = IG user id
//  - EAA…  (Unified / Facebook Login)   -> graph.facebook.com,  node pesan = Page id (atau IG id kalau tanpa Page)

export const GRAPH_VERSION = Deno.env.get("IG_GRAPH_VERSION") ?? "v25.0";

export type Host = "instagram" | "facebook";
export type Ctx = { token: string; host: Host; igId: string; msgNode: string };

const base = (h: Host) =>
  h === "instagram" ? `https://graph.instagram.com/${GRAPH_VERSION}` : `https://graph.facebook.com/${GRAPH_VERSION}`;

export class IgError extends Error {
  constructor(message: string, public status: number, public body: unknown) {
    super(message);
  }
}

async function call<T>(
  host: Host,
  method: "GET" | "POST",
  path: string,
  token: string,
  opts: { query?: Record<string, string>; json?: unknown } = {},
): Promise<T> {
  const url = new URL(path.startsWith("http") ? path : `${base(host)}/${path.replace(/^\//, "")}`);
  for (const [k, v] of Object.entries(opts.query ?? {})) url.searchParams.set(k, v);
  if (host === "facebook" && !url.searchParams.has("access_token")) url.searchParams.set("access_token", token);
  const res = await fetch(url, {
    method,
    headers: {
      ...(host === "instagram" ? { Authorization: `Bearer ${token}` } : {}),
      ...(opts.json ? { "Content-Type": "application/json" } : {}),
    },
    body: opts.json ? JSON.stringify(opts.json) : undefined,
  });
  const text = await res.text();
  let body: unknown = text;
  try { body = JSON.parse(text); } catch { /* biarin teks */ }
  if (!res.ok) {
    // deno-lint-ignore no-explicit-any
    const msg = (body as any)?.error?.message ?? `HTTP ${res.status}`;
    throw new IgError(msg, res.status, body);
  }
  return body as T;
}

const c = <T>(ctx: Ctx, method: "GET" | "POST", path: string, opts?: { query?: Record<string, string>; json?: unknown }) =>
  call<T>(ctx.host, method, path, ctx.token, opts);

// ---------- deteksi akun dari token ----------
export type Resolved = Ctx & { username: string; expiresAt: string | null; mode: string };

export async function resolveAccount(rawToken: string): Promise<Resolved> {
  const token = rawToken.trim();
  const tried: string[] = [];

  if (token.startsWith("IG")) {
    const me = await call<{ user_id: string; username: string }>("instagram", "GET", "me", token, {
      query: { fields: "user_id,username" },
    });
    let expiresAt: string | null = null;
    let finalToken = token;
    try {
      const r = await refreshToken({ token, host: "instagram", igId: me.user_id, msgNode: me.user_id });
      finalToken = r.access_token;
      expiresAt = new Date(Date.now() + r.expires_in * 1000).toISOString();
    } catch { /* token <24 jam belum bisa di-refresh */ }
    return { token: finalToken, host: "instagram", igId: me.user_id, msgNode: me.user_id, username: me.username, expiresAt, mode: "instagram-login" };
  }

  // Token Facebook (EAA…)
  const expiresAt = await fbExpiry(token);

  // a) Unified login: Business Integration System User token -> akun IG yang di-assign
  try {
    // deno-lint-ignore no-explicit-any
    const r: any = await call("facebook", "GET", "me/assigned_instagram_accounts", token, { query: { fields: "id,username" } });
    const acc = (r.data ?? [])[0];
    if (acc?.id) {
      let username = acc.username ?? "";
      if (!username) {
        try {
          const u = await call<{ username?: string }>("facebook", "GET", acc.id, token, { query: { fields: "username" } });
          username = u.username ?? "";
        } catch { /* biarin kosong */ }
      }
      return { token, host: "facebook", igId: acc.id, msgNode: acc.id, username, expiresAt, mode: "unified-login" };
    }
    tried.push(`assigned_instagram_accounts: ${(r.data ?? []).length} akun`);
  } catch (e) { tried.push(`assigned_instagram_accounts: ${String(e)}`); }

  // b) token yang langsung mewakili akun IG
  try {
    const me = await call<{ id: string; username?: string }>("facebook", "GET", "me", token, { query: { fields: "id,username" } });
    if (me.username) {
      return { token, host: "facebook", igId: me.id, msgNode: me.id, username: me.username, expiresAt, mode: "unified-ig" };
    }
  } catch (e) { tried.push(`me: ${String(e)}`); }

  // b) token user/system user -> cari Page yang terhubung ke IG
  try {
    // deno-lint-ignore no-explicit-any
    const pages: any = await call("facebook", "GET", "me/accounts", token, {
      query: { fields: "id,name,access_token,instagram_business_account{id,username}", limit: "100" },
    });
    // deno-lint-ignore no-explicit-any
    const p = (pages.data ?? []).find((x: any) => x.instagram_business_account);
    if (p) {
      return {
        token: p.access_token ?? token, host: "facebook", igId: p.instagram_business_account.id,
        msgNode: p.id, username: p.instagram_business_account.username ?? "", expiresAt, mode: "facebook-page",
      };
    }
    tried.push(`me/accounts: ${(pages.data ?? []).length} page, tidak ada yang terhubung ke IG`);
  } catch (e) { tried.push(`me/accounts: ${String(e)}`); }

  // c) Page token langsung
  try {
    // deno-lint-ignore no-explicit-any
    const pg: any = await call("facebook", "GET", "me", token, { query: { fields: "id,name,instagram_business_account{id,username}" } });
    if (pg.instagram_business_account) {
      return {
        token, host: "facebook", igId: pg.instagram_business_account.id, msgNode: pg.id,
        username: pg.instagram_business_account.username ?? "", expiresAt, mode: "facebook-page-token",
      };
    }
    tried.push("me (page): tidak ada instagram_business_account");
  } catch (e) { tried.push(`me (page): ${String(e)}`); }

  throw new Error(`Token kebaca, tapi akun Instagram-nya nggak ketemu. Detail: ${tried.join(" | ")}`);
}

async function fbExpiry(token: string): Promise<string | null> {
  try {
    // deno-lint-ignore no-explicit-any
    const r: any = await call("facebook", "GET", "debug_token", token, { query: { input_token: token } });
    const exp = r?.data?.expires_at;
    if (!exp) return null; // 0 = tidak kedaluwarsa
    return new Date(exp * 1000).toISOString();
  } catch { return null; }
}

// ---------- endpoint ----------
export type Media = {
  id: string; caption?: string; media_type: string; media_url?: string;
  thumbnail_url?: string; permalink: string; timestamp: string;
};
export const listMedia = (ctx: Ctx, limit = 12) =>
  c<{ data: Media[] }>(ctx, "GET", `${ctx.igId}/media`, {
    query: { fields: "id,caption,media_type,media_url,thumbnail_url,permalink,timestamp", limit: String(limit) },
  }).then((r) => r.data ?? []);

export type Comment = {
  id: string; text?: string; timestamp: string; username?: string;
  from?: { id: string; username?: string };
};
export async function listComments(ctx: Ctx, mediaId: string, maxPages = 2): Promise<Comment[]> {
  const out: Comment[] = [];
  let next: string | undefined = undefined;
  let page = 0;
  do {
    // deno-lint-ignore no-explicit-any
    const r: any = next
      ? await c(ctx, "GET", next)
      : await c(ctx, "GET", `${mediaId}/comments`, {
          query: { fields: "id,text,timestamp,username,from{id,username}", limit: "50" },
        });
    out.push(...(r.data ?? []));
    next = r.paging?.next;
    page++;
  } while (next && page < maxPages);
  return out;
}

export const replyToComment = (ctx: Ctx, commentId: string, message: string) =>
  c<{ id: string }>(ctx, "POST", `${commentId}/replies`, { query: { message } });

export type QuickReply = { content_type: "text"; title: string; payload: string };
export type OutMessage =
  | { text: string; quick_replies?: QuickReply[] }
  | { attachment: { type: "template"; payload: Record<string, unknown> } };

export const sendPrivateReply = (ctx: Ctx, commentId: string, message: OutMessage) =>
  c<{ recipient_id: string; message_id: string }>(ctx, "POST", `${ctx.msgNode}/messages`, {
    json: { recipient: { comment_id: commentId }, message },
  });

export const sendDm = (ctx: Ctx, igsid: string, message: OutMessage) =>
  c<{ recipient_id: string; message_id: string }>(ctx, "POST", `${ctx.msgNode}/messages`, {
    json: { recipient: { id: igsid }, message },
  });

export type Profile = { username?: string; is_user_follow_business?: boolean };
export const getProfile = (ctx: Ctx, igsid: string) =>
  c<Profile>(ctx, "GET", igsid, { query: { fields: "username,is_user_follow_business" } });

export type ConvMessage = { id: string; created_time: string; from?: { id: string; username?: string }; message?: string };
export async function latestMessagesWith(ctx: Ctx, igsid: string): Promise<ConvMessage[]> {
  // deno-lint-ignore no-explicit-any
  const convs: any = await c(ctx, "GET", `${ctx.msgNode}/conversations`, {
    query: { platform: "instagram", user_id: igsid, fields: "id" },
  });
  const convId = convs?.data?.[0]?.id;
  if (!convId) return [];
  // deno-lint-ignore no-explicit-any
  const r: any = await c(ctx, "GET", convId, {
    query: { fields: "messages.limit(10){id,created_time,from,message}" },
  });
  return r?.messages?.data ?? [];
}

/** Cek cepat setelah simpan token: bisa baca post & inbox? */
export async function selfTest(ctx: Ctx): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  try { out.media = `ok (${(await listMedia(ctx, 3)).length} post)`; } catch (e) { out.media = `GAGAL: ${String(e)}`; }
  try {
    // deno-lint-ignore no-explicit-any
    const r: any = await c(ctx, "GET", `${ctx.msgNode}/conversations`, { query: { platform: "instagram", limit: "1" } });
    out.inbox = `ok (${(r.data ?? []).length} percakapan terbaca)`;
  } catch (e) { out.inbox = `GAGAL: ${String(e)}`; }
  return out;
}

/** Refresh hanya untuk token Instagram Login (IGAA). Token Facebook tidak perlu. */
export const refreshToken = (ctx: Ctx) =>
  call<{ access_token: string; expires_in: number }>(
    "instagram", "GET", "https://graph.instagram.com/refresh_access_token", ctx.token,
    { query: { grant_type: "ig_refresh_token", access_token: ctx.token } },
  );

/** Langganan webhook untuk akun IG ini (Unified/Facebook: POST /{ig-id}/subscribed_apps). */
export const subscribeApp = (ctx: Ctx, fields: string[]) =>
  c<unknown>(ctx, "POST", `${ctx.host === "instagram" ? "me" : ctx.igId}/subscribed_apps`, {
    query: { subscribed_fields: fields.join(",") },
  });
