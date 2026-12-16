// Pembungkus kecil Instagram API (Instagram API with Instagram Login, host graph.instagram.com)

export const GRAPH_VERSION = Deno.env.get("IG_GRAPH_VERSION") ?? "v25.0";
const BASE = `https://graph.instagram.com/${GRAPH_VERSION}`;

export class IgError extends Error {
  constructor(message: string, public status: number, public body: unknown) {
    super(message);
  }
  get code(): number | undefined {
    // deno-lint-ignore no-explicit-any
    return (this.body as any)?.error?.code;
  }
}

async function call<T>(
  method: "GET" | "POST",
  path: string,
  token: string,
  opts: { query?: Record<string, string>; json?: unknown } = {},
): Promise<T> {
  const url = new URL(path.startsWith("http") ? path : `${BASE}/${path.replace(/^\//, "")}`);
  for (const [k, v] of Object.entries(opts.query ?? {})) url.searchParams.set(k, v);
  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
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

export type Me = { user_id: string; username: string; id?: string };
export const getMe = (t: string) =>
  call<Me>("GET", "me", t, { query: { fields: "user_id,username" } });

export type Media = {
  id: string; caption?: string; media_type: string; media_url?: string;
  thumbnail_url?: string; permalink: string; timestamp: string;
};
export const listMedia = (t: string, igUserId: string, limit = 12) =>
  call<{ data: Media[] }>("GET", `${igUserId}/media`, t, {
    query: { fields: "id,caption,media_type,media_url,thumbnail_url,permalink,timestamp", limit: String(limit) },
  }).then((r) => r.data ?? []);

export type Comment = {
  id: string; text?: string; timestamp: string; username?: string;
  from?: { id: string; username?: string };
};
export async function listComments(t: string, mediaId: string, maxPages = 2): Promise<Comment[]> {
  const out: Comment[] = [];
  let next: string | undefined = undefined;
  let page = 0;
  do {
    // deno-lint-ignore no-explicit-any
    const r: any = next
      ? await call("GET", next, t)
      : await call("GET", `${mediaId}/comments`, t, {
          query: { fields: "id,text,timestamp,username,from{id,username}", limit: "50" },
        });
    out.push(...(r.data ?? []));
    next = r.paging?.next;
    page++;
  } while (next && page < maxPages);
  return out;
}

export const replyToComment = (t: string, commentId: string, message: string) =>
  call<{ id: string }>("POST", `${commentId}/replies`, t, { query: { message } });

export type QuickReply = { content_type: "text"; title: string; payload: string };
export type OutMessage = { text: string; quick_replies?: QuickReply[] };

export const sendPrivateReply = (t: string, igUserId: string, commentId: string, message: OutMessage) =>
  call<{ recipient_id: string; message_id: string }>("POST", `${igUserId}/messages`, t, {
    json: { recipient: { comment_id: commentId }, message },
  });

export const sendDm = (t: string, igUserId: string, igsid: string, message: OutMessage) =>
  call<{ recipient_id: string; message_id: string }>("POST", `${igUserId}/messages`, t, {
    json: { recipient: { id: igsid }, message },
  });

export type Profile = { username?: string; is_user_follow_business?: boolean };
export const getProfile = (t: string, igsid: string) =>
  call<Profile>("GET", igsid, t, { query: { fields: "username,is_user_follow_business" } });

export type ConvMessage = { id: string; created_time: string; from?: { id: string; username?: string }; message?: string };
export async function latestMessagesWith(t: string, igUserId: string, igsid: string): Promise<ConvMessage[]> {
  // deno-lint-ignore no-explicit-any
  const convs: any = await call("GET", `${igUserId}/conversations`, t, {
    query: { platform: "instagram", user_id: igsid, fields: "id" },
  });
  const convId = convs?.data?.[0]?.id;
  if (!convId) return [];
  // deno-lint-ignore no-explicit-any
  const c: any = await call("GET", convId, t, {
    query: { fields: "messages.limit(10){id,created_time,from,message}" },
  });
  return c?.messages?.data ?? [];
}

export const refreshToken = (t: string) =>
  call<{ access_token: string; expires_in: number }>(
    "GET",
    "https://graph.instagram.com/refresh_access_token",
    t,
    { query: { grant_type: "ig_refresh_token", access_token: t } },
  );
