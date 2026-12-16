import { createClient } from "@supabase/supabase-js";

const url = import.meta.env.VITE_SUPABASE_URL as string;
const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string;
export const configured = Boolean(url && key);
export const supabase = createClient(url || "http://localhost", key || "missing");

export async function admin<T = any>(action: string, payload: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await supabase.functions.invoke("admin", { body: { action, ...payload } });
  if (error) {
    // ambil pesan error dari body kalau ada
    const ctx = (error as any).context;
    let msg = error.message;
    try { msg = (await ctx.json()).error ?? msg; } catch { /* abaikan */ }
    throw new Error(msg);
  }
  if ((data as any)?.error) throw new Error((data as any).error);
  return data as T;
}

export type Automation = {
  id: string; name: string; active: boolean; media_id: string | null; media_caption: string | null;
  media_permalink: string | null; media_thumb: string | null; keywords: string[]; match_mode: "contains" | "exact";
  public_replies: string[]; dm_opening: string; dm_button_label: string; require_follow: boolean;
  follow_prompt: string; follow_button_label: string; link_message: string; max_follow_checks: number;
  created_at: string; updated_at: string;
};

export type Lead = {
  id: string; automation_id: string; media_id: string; comment_id: string; comment_text: string | null;
  comment_at: string | null; commenter_username: string | null; status: string; follow_checks: number;
  public_reply_sent: boolean; error: string | null; created_at: string; updated_at: string;
};

export type Media = {
  id: string; caption?: string; media_type: string; media_url?: string; thumbnail_url?: string;
  permalink: string; timestamp: string;
};

export const STATUS_LABEL: Record<string, string> = {
  new: "Baru",
  dm_sent: "DM terkirim",
  not_following: "Belum follow",
  link_sent: "Link terkirim",
  expired: "Kedaluwarsa",
  skipped: "Dilewati",
  error: "Error",
};

export const emptyAutomation = (): Omit<Automation, "id" | "created_at" | "updated_at"> => ({
  name: "",
  active: true,
  media_id: null,
  media_caption: null,
  media_permalink: null,
  media_thumb: null,
  keywords: [],
  match_mode: "contains",
  public_replies: [
    "Udah aku kirim ke DM ya {username} 🙌",
    "Cek DM kamu ya kak 📩",
    "Siap, link-nya meluncur ke DM 🚀",
    "Done! Cek inbox ya 👀",
  ],
  dm_opening: "Halo {username} 👋 makasih udah komen! Tap tombol di bawah ya biar link-nya langsung aku kirim 👇",
  dm_button_label: "Kirim link-nya 🔗",
  require_follow: true,
  follow_prompt:
    "Eh, kayaknya kamu belum follow @ejjaarf 😅 Link ini khusus buat yang follow. Follow dulu, terus tap tombol di bawah ya 👇",
  follow_button_label: "Udah follow ✅",
  link_message: "Nih link-nya 👉 https://\n\nKalau abis baca masih bingung, bales DM ini aja ya.",
  max_follow_checks: 3,
});

export const fmtTime = (s?: string | null) =>
  s ? new Date(s).toLocaleString("id-ID", { dateStyle: "medium", timeStyle: "short" }) : "–";
