// Logika murni (tanpa I/O) supaya gampang dites.

export type AutomationLike = {
  id: string;
  media_id: string | null;
  keywords: string[];
  match_mode: "contains" | "exact";
  created_at: string;
};

export function normalize(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    // buang emoji, tanda baca, mention; sisakan huruf, angka, spasi
    .replace(/@[\w.]+/g, " ")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function matchesKeywords(text: string, keywords: string[], mode: "contains" | "exact"): boolean {
  const kws = keywords.map(normalize).filter(Boolean);
  if (kws.length === 0) return true; // tanpa keyword = semua komen
  const t = normalize(text);
  if (!t) return false;
  if (mode === "exact") return kws.includes(t);
  const words = new Set(t.split(" "));
  return kws.some((k) => (k.includes(" ") ? ` ${t} `.includes(` ${k} `) : words.has(k)));
}

/** Pilih automasi pertama yang cocok. Automasi khusus post menang atas automasi "semua post". */
export function pickAutomation<A extends AutomationLike>(
  automations: A[],
  mediaId: string,
  commentText: string,
  commentAt: Date,
): A | undefined {
  const sorted = [...automations].sort((a, b) => Number(b.media_id !== null) - Number(a.media_id !== null));
  return sorted.find((a) =>
    (a.media_id === null || a.media_id === mediaId) &&
    commentAt >= new Date(a.created_at) &&
    matchesKeywords(commentText, a.keywords, a.match_mode)
  );
}

export function fill(template: string, vars: Record<string, string | undefined>): string {
  return template.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? "").slice(0, 950); // batas 1000 byte Meta
}

export function pickRandom<T>(arr: T[]): T | undefined {
  return arr.length ? arr[Math.floor(Math.random() * arr.length)] : undefined;
}

export const SEVEN_DAYS = 7 * 24 * 3600 * 1000;
export const DAY = 24 * 3600 * 1000;
