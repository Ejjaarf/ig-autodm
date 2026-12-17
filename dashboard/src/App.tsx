import { useEffect, useMemo, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import {
  admin, Automation, configured, emptyAutomation, fmtTime, Lead, Media, STATUS_LABEL, supabase,
} from "./lib";

type Tab = "automasi" | "log" | "pengaturan";

export default function App() {
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);
  const [tab, setTab] = useState<Tab>("automasi");

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => { setSession(data.session); setReady(true); });
    const { data } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => data.subscription.unsubscribe();
  }, []);

  if (!configured) {
    return <div className="center"><div className="card narrow">
      <h2>Belum dikonfigurasi</h2>
      <p className="muted">Isi <code>VITE_SUPABASE_URL</code> dan <code>VITE_SUPABASE_ANON_KEY</code> di environment variables Vercel, lalu deploy ulang.</p>
    </div></div>;
  }
  if (!ready) return null;
  if (!session) return <Login />;

  return (
    <div className="shell">
      <header className="top">
        <div className="brand"><span className="dot" /> IG Auto-DM</div>
        <nav>
          {(["automasi", "log", "pengaturan"] as Tab[]).map((t) => (
            <button key={t} className={tab === t ? "tab on" : "tab"} onClick={() => setTab(t)}>
              {t === "automasi" ? "Automasi" : t === "log" ? "Log" : "Pengaturan"}
            </button>
          ))}
        </nav>
        <button className="ghost small" onClick={() => supabase.auth.signOut()}>Keluar</button>
      </header>
      <main>
        {tab === "automasi" && <Automations />}
        {tab === "log" && <Logs />}
        {tab === "pengaturan" && <Settings />}
      </main>
    </div>
  );
}

/* ---------------- Login ---------------- */
function Login() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setMsg("");
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) setMsg(error.message);
    setBusy(false);
  };

  return (
    <div className="center">
      <form className="card narrow" onSubmit={submit}>
        <div className="brand big"><span className="dot" /> IG Auto-DM</div>
        <p className="muted">Masuk pakai akun yang lo bikin di Supabase Auth.</p>
        <label>Email<input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required /></label>
        <label>Password<input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required /></label>
        {msg && <p className="err">{msg}</p>}
        <button className="primary" disabled={busy}>{busy ? "Masuk…" : "Masuk"}</button>
      </form>
    </div>
  );
}

/* ---------------- Automasi ---------------- */
type Stats = Record<string, Record<string, number>>;

function Automations() {
  const [items, setItems] = useState<Automation[]>([]);
  const [stats, setStats] = useState<Stats>({});
  const [editing, setEditing] = useState<Partial<Automation> | null>(null);
  const [err, setErr] = useState("");

  const load = async () => {
    const { data, error } = await supabase.from("automations").select("*").order("created_at", { ascending: false });
    if (error) return setErr(error.message);
    setItems((data ?? []) as Automation[]);
    const { data: leads } = await supabase.from("leads").select("automation_id,status").limit(10000);
    const s: Stats = {};
    for (const l of leads ?? []) {
      s[l.automation_id] ??= {};
      s[l.automation_id][l.status] = (s[l.automation_id][l.status] ?? 0) + 1;
    }
    setStats(s);
  };
  useEffect(() => { load(); }, []);

  const toggle = async (a: Automation) => {
    await supabase.from("automations").update({ active: !a.active }).eq("id", a.id);
    load();
  };
  const remove = async (a: Automation) => {
    if (!confirm(`Hapus automasi "${a.name}" beserta log-nya? Ini nggak bisa dibatalin.`)) return;
    await supabase.from("automations").delete().eq("id", a.id);
    load();
  };

  if (editing) {
    return <Editor initial={editing} onDone={() => { setEditing(null); load(); }} />;
  }

  return (
    <section>
      <div className="row between">
        <h1>Automasi</h1>
        <button className="primary" onClick={() => setEditing(emptyAutomation())}>+ Automasi baru</button>
      </div>
      {err && <p className="err">{err}</p>}
      {items.length === 0 && (
        <div className="card empty">
          <p>Belum ada automasi. Bikin satu: pilih post, isi keyword, tulis DM-nya.</p>
        </div>
      )}
      <div className="grid">
        {items.map((a) => {
          const s = stats[a.id] ?? {};
          const total = Object.entries(s).filter(([k]) => k !== "skipped").reduce((n, [, v]) => n + v, 0);
          const sent = s.link_sent ?? 0;
          return (
            <div key={a.id} className={a.active ? "card auto" : "card auto off"}>
              <div className="row gap">
                {a.media_thumb ? <img className="thumb" src={a.media_thumb} alt="" /> : <div className="thumb ph">5 post<br />terbaru</div>}
                <div className="grow">
                  <div className="row between">
                    <h3>{a.name}</h3>
                    <span className={a.active ? "pill on" : "pill"}>{a.active ? "Aktif" : "Mati"}</span>
                  </div>
                  <p className="muted clamp">{a.media_caption || (a.media_id ? "(tanpa caption)" : "Berlaku buat 5 post terbaru (≤7 hari)")}</p>
                  <div className="chips">
                    {a.keywords.length ? a.keywords.map((k) => <span key={k} className="chip">{k}</span>) : <span className="chip">semua komen</span>}
                    {a.require_follow && <span className="chip blue">follow-gate</span>}
                  </div>
                </div>
              </div>
              <div className="stats">
                <Stat n={total} label="Komen cocok" />
                <Stat n={(s.dm_sent ?? 0)} label="Nunggu tap" />
                <Stat n={s.not_following ?? 0} label="Belum follow" />
                <Stat n={sent} label="Link terkirim" accent />
                <Stat n={total ? Math.round((sent / total) * 100) : 0} label="Konversi %" />
              </div>
              <div className="row gap end">
                <button className="ghost small" onClick={() => toggle(a)}>{a.active ? "Matikan" : "Nyalakan"}</button>
                <button className="ghost small" onClick={() => setEditing(a)}>Edit</button>
                <button className="ghost small danger" onClick={() => remove(a)}>Hapus</button>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function Stat({ n, label, accent }: { n: number; label: string; accent?: boolean }) {
  return <div className={accent ? "stat accent" : "stat"}><b>{n}</b><span>{label}</span></div>;
}

function Editor({ initial, onDone }: { initial: Partial<Automation>; onDone: () => void }) {
  const [a, setA] = useState<Partial<Automation>>(initial);
  const [media, setMedia] = useState<Media[] | null>(null);
  const [mediaErr, setMediaErr] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof Automation>(k: K, v: Automation[K]) => setA((p) => ({ ...p, [k]: v }));

  useEffect(() => {
    admin<{ media: Media[] }>("list_media", { limit: 18 })
      .then((r) => setMedia(r.media))
      .catch((e) => setMediaErr(e.message));
  }, []);

  const pick = (m: Media | null) => {
    setA((p) => ({
      ...p,
      media_id: m?.id ?? null,
      media_caption: m?.caption?.slice(0, 200) ?? null,
      media_permalink: m?.permalink ?? null,
      media_thumb: m ? (m.thumbnail_url ?? m.media_url ?? null) : null,
    }));
  };

  const save = async () => {
    setErr("");
    if (!a.name?.trim()) return setErr("Nama automasi wajib diisi.");
    if (!a.dm_opening?.trim() || !a.link_message?.trim()) return setErr("DM pembuka dan pesan link wajib diisi.");
    if ((a.dm_button_label ?? "").length > 20 || (a.follow_button_label ?? "").length > 20)
      return setErr("Teks tombol maksimal 20 karakter (batas Instagram).");
    setBusy(true);
    const { id, created_at, updated_at, ...row } = a as Automation;
    const q = id ? supabase.from("automations").update(row).eq("id", id) : supabase.from("automations").insert(row);
    const { error } = await q;
    setBusy(false);
    if (error) return setErr(error.message);
    onDone();
  };

  return (
    <section>
      <div className="row between">
        <h1>{a.id ? "Edit automasi" : "Automasi baru"}</h1>
        <button className="ghost" onClick={onDone}>Batal</button>
      </div>

      <div className="card form">
        <label>Nama automasi<input value={a.name ?? ""} onChange={(e) => set("name", e.target.value)} placeholder="cth: Reels Boncos Fix Kit" /></label>

        <div>
          <div className="lbl">Post</div>
          {mediaErr && <p className="err">Gagal ambil post: {mediaErr}</p>}
          {!media && !mediaErr && <p className="muted">Ngambil post terbaru…</p>}
          {media && (
            <div className="media-grid">
              <button type="button" className={a.media_id === null ? "media sel" : "media"} onClick={() => pick(null)}>
                <div className="thumb ph">5 post<br />terbaru</div>
              </button>
              {media.map((m) => (
                <button type="button" key={m.id} className={a.media_id === m.id ? "media sel" : "media"} onClick={() => pick(m)} title={m.caption}>
                  <img src={m.thumbnail_url ?? m.media_url} alt="" />
                </button>
              ))}
            </div>
          )}
          <p className="hint">Komen cuma bisa dibales via DM maksimal 7 hari setelah komen dibuat. Komen yang masuk sebelum automasi dibuat nggak akan diproses.</p>
        </div>

        <div className="two">
          <label>Keyword (pisah koma, kosongin = semua komen)
            <input value={(a.keywords ?? []).join(", ")}
              onChange={(e) => set("keywords", e.target.value.split(",").map((s) => s.trim()).filter(Boolean))}
              placeholder="BONCOS, mau, link" />
          </label>
          <label>Cara cocokkan
            <select value={a.match_mode} onChange={(e) => set("match_mode", e.target.value as "contains" | "exact")}>
              <option value="contains">Komen mengandung keyword</option>
              <option value="exact">Komen persis sama dengan keyword</option>
            </select>
          </label>
        </div>

        <label>Balasan komen publik (1 baris = 1 variasi, dipilih acak. Kosongin kalau nggak mau bales publik)
          <textarea rows={4} value={(a.public_replies ?? []).join("\n")}
            onChange={(e) => set("public_replies", e.target.value.split("\n"))} />
        </label>

        <h3 className="sec">DM pembuka</h3>
        <label>Pesan<textarea rows={3} value={a.dm_opening ?? ""} onChange={(e) => set("dm_opening", e.target.value)} /></label>
        <label>Teks tombol (maks 20)<input value={a.dm_button_label ?? ""} maxLength={20} onChange={(e) => set("dm_button_label", e.target.value)} /></label>
        <p className="hint">Tombol ini wajib: Instagram baru ngizinin cek follow & kirim pesan lanjutan setelah orangnya tap/bales.</p>

        <h3 className="sec">Follow-gate</h3>
        <label className="check">
          <input type="checkbox" checked={!!a.require_follow} onChange={(e) => set("require_follow", e.target.checked)} />
          Wajib follow dulu sebelum dapat link
        </label>
        {a.require_follow && <>
          <label>Pesan kalau belum follow<textarea rows={3} value={a.follow_prompt ?? ""} onChange={(e) => set("follow_prompt", e.target.value)} /></label>
          <div className="two">
            <label>Teks tombol (maks 20)<input value={a.follow_button_label ?? ""} maxLength={20} onChange={(e) => set("follow_button_label", e.target.value)} /></label>
            <label>Maksimal cek ulang<input type="number" min={1} max={10} value={a.max_follow_checks ?? 3} onChange={(e) => set("max_follow_checks", Number(e.target.value))} /></label>
          </div>
        </>}

        <h3 className="sec">Pesan link</h3>
        <label>Pesan<textarea rows={4} value={a.link_message ?? ""} onChange={(e) => set("link_message", e.target.value)} /></label>
        <p className="hint">Pakai <code>{"{username}"}</code> buat nyebut nama orangnya. Maks ±950 karakter per pesan.</p>

        <label className="check">
          <input type="checkbox" checked={!!a.active} onChange={(e) => set("active", e.target.checked)} /> Aktif
        </label>

        {err && <p className="err">{err}</p>}
        <div className="row end gap">
          <button className="ghost" onClick={onDone}>Batal</button>
          <button className="primary" disabled={busy} onClick={save}>{busy ? "Menyimpan…" : "Simpan"}</button>
        </div>
      </div>
    </section>
  );
}

/* ---------------- Log ---------------- */
function Logs() {
  const [leads, setLeads] = useState<Lead[]>([]);
  const [names, setNames] = useState<Record<string, string>>({});
  const [runs, setRuns] = useState<any[]>([]);
  const [filter, setFilter] = useState("all");

  const load = async () => {
    const [{ data: l }, { data: a }, { data: r }] = await Promise.all([
      supabase.from("leads").select("*").order("created_at", { ascending: false }).limit(300),
      supabase.from("automations").select("id,name"),
      supabase.from("run_log").select("*").order("at", { ascending: false }).limit(40),
    ]);
    setLeads((l ?? []) as Lead[]);
    setNames(Object.fromEntries((a ?? []).map((x) => [x.id, x.name])));
    setRuns(r ?? []);
  };
  useEffect(() => { load(); const t = setInterval(load, 20000); return () => clearInterval(t); }, []);

  const shown = useMemo(() => (filter === "all" ? leads : leads.filter((l) => l.status === filter)), [leads, filter]);

  return (
    <section>
      <div className="row between">
        <h1>Log</h1>
        <div className="row gap">
          <select value={filter} onChange={(e) => setFilter(e.target.value)}>
            <option value="all">Semua status</option>
            {Object.entries(STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
          <button className="ghost" onClick={load}>Muat ulang</button>
        </div>
      </div>
      <div className="card table-wrap">
        <table>
          <thead><tr><th>Waktu komen</th><th>User</th><th>Komen</th><th>Automasi</th><th>Status</th><th>Catatan</th></tr></thead>
          <tbody>
            {shown.map((l) => (
              <tr key={l.id}>
                <td className="nowrap">{fmtTime(l.comment_at)}</td>
                <td>{l.commenter_username ? <a href={`https://instagram.com/${l.commenter_username}`} target="_blank" rel="noreferrer">@{l.commenter_username}</a> : "–"}</td>
                <td className="clamp1">{l.comment_text}</td>
                <td>{names[l.automation_id] ?? "–"}</td>
                <td><span className={`st ${l.status}`}>{STATUS_LABEL[l.status] ?? l.status}</span></td>
                <td className="muted small">{l.error ?? (l.follow_checks ? `cek follow ${l.follow_checks}x` : "")}</td>
              </tr>
            ))}
            {!shown.length && <tr><td colSpan={6} className="muted">Belum ada data.</td></tr>}
          </tbody>
        </table>
      </div>

      <h3 className="sec">Log sistem</h3>
      <div className="card table-wrap">
        <table>
          <tbody>
            {runs.map((r) => (
              <tr key={r.id}>
                <td className="nowrap">{fmtTime(r.at)}</td>
                <td><span className={`lvl ${r.level}`}>{r.level}</span></td>
                <td>{r.message}</td>
                <td className="muted small mono">{r.detail ? JSON.stringify(r.detail) : ""}</td>
              </tr>
            ))}
            {!runs.length && <tr><td className="muted">Belum ada log.</td></tr>}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/* ---------------- Pengaturan ---------------- */
function Settings() {
  const [acct, setAcct] = useState<any>(null);
  const [token, setToken] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  const load = () => supabase.from("ig_account_public").select("*").maybeSingle().then(({ data }) => setAcct(data));
  useEffect(() => { load(); }, []);

  const save = async () => {
    setBusy(true); setMsg("");
    try {
      const r = await admin<{ username: string; mode: string; test: Record<string, string> }>("save_token", { token });
      const t = Object.entries(r.test ?? {}).map(([k, v]) => `${k}: ${v}`).join(" · ");
      setMsg(`Tersambung ke @${r.username} ✅ (${r.mode}) — ${t}`);
      setToken("");
      load();
    } catch (e: any) { setMsg(`Gagal: ${e.message}`); }
    setBusy(false);
  };

  const runNow = async () => {
    setBusy(true); setMsg("");
    try {
      const r = await admin("run_now");
      setMsg(`Selesai: ${JSON.stringify(r)}`);
    } catch (e: any) { setMsg(`Gagal: ${e.message}`); }
    setBusy(false);
  };

  return (
    <section>
      <h1>Pengaturan</h1>
      <div className="card form">
        <h3>Akun Instagram</h3>
        {acct ? (
          <p>Tersambung ke <b>@{acct.username}</b> · token di-refresh {fmtTime(acct.token_refreshed_at)}
            {acct.token_expires_at && <> · berlaku sampai {fmtTime(acct.token_expires_at)}</>}</p>
        ) : <p className="muted">Belum ada akun tersambung.</p>}
        <label>Access token (Meta App → Instagram → API setup → Buat token akses → Generate token). Bisa diawali EAA… atau IGAA…
          <input type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="EAA… / IGAA…" autoComplete="off" />
        </label>
        <p className="hint">Token disimpan di database dan nggak pernah dikirim balik ke browser. Sistem nge-refresh otomatis tiap 7 hari.</p>
        <div className="row gap">
          <button className="primary" disabled={busy || !token} onClick={save}>Simpan token</button>
          <button className="ghost" disabled={busy || !acct} onClick={runNow}>Jalankan pengecekan sekarang</button>
        </div>
        {msg && <p className={msg.startsWith("Gagal") ? "err" : "ok"}>{msg}</p>}
      </div>
      {acct && <WebhookPanel />}
    </section>
  );
}

function WebhookPanel() {
  const [st, setSt] = useState<any>(null);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const load = () => admin("webhook_status").then(setSt).catch((e) => setMsg(`Gagal: ${e.message}`));
  useEffect(() => { load(); }, []);

  const act = async (action: string, payload: Record<string, unknown> = {}) => {
    setBusy(true); setMsg("");
    try {
      const r = await admin(action, payload);
      setMsg(`Berhasil: ${JSON.stringify(r)}`);
      load();
    } catch (e: any) { setMsg(`Gagal: ${e.message}`); }
    setBusy(false);
  };

  if (!st) return <div className="card form"><h3>Webhook</h3><p className="muted">Memuat…</p>{msg && <p className="err">{msg}</p>}</div>;
  return (
    <div className="card form">
      <h3>Webhook (real-time)</h3>
      <p className="hint">Isi 2 nilai ini di Meta App → Instagram → API setup → 3. Konfigurasi webhook.</p>
      <label>Callback URL<input readOnly value={st.callback_url} onFocus={(e) => e.target.select()} /></label>
      <label>Verify token<input readOnly value={st.verify_token} onFocus={(e) => e.target.select()} /></label>
      <p className="small">App Secret di server: {st.secret_set ? <b className="ok">sudah diisi ✅</b> : <b className="err">belum diisi</b>}</p>
      <div className="row gap">
        <button className="ghost" disabled={busy} onClick={() => act("subscribe_webhook")}>Langganan webhook untuk akun ini</button>
        <button className="ghost" disabled={busy} onClick={load}>Muat ulang</button>
      </div>

      <h3 className="sec">Gaya tombol di DM</h3>
      <div className="row gap">
        <label className="check"><input type="radio" checked={st.button_style !== "template"} onChange={() => act("set_button_style", { style: "quick" })} /> Chip (quick reply)</label>
        <label className="check"><input type="radio" checked={st.button_style === "template"} onChange={() => act("set_button_style", { style: "template" })} /> Tombol kotak (butuh webhook jalan)</label>
      </div>
      <p className="hint">Tombol kotak cuma kebaca lewat webhook. Pakai setelah event di bawah terbukti masuk.</p>

      <h3 className="sec">Event terakhir dari Meta</h3>
      {st.last.length === 0 ? <p className="muted">Belum ada event masuk.</p> : (
        <table><tbody>
          {st.last.map((e: any, i: number) => (
            <tr key={i}><td className="nowrap">{fmtTime(e.at)}</td><td>{e.processed ? "✅" : "⚠️"}</td><td className="small">{e.note}</td></tr>
          ))}
        </tbody></table>
      )}
      {msg && <p className={msg.startsWith("Gagal") ? "err" : "ok"}>{msg}</p>}
    </div>
  );
}
