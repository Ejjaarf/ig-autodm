-- IG Auto-DM: skema database
-- Jalankan sekali di Supabase (SQL Editor atau `supabase db push`).

create extension if not exists pg_cron;
create extension if not exists pg_net;

-- Siapa saja yang boleh buka dashboard (isi email lo sendiri)
create table if not exists app_admins (
  email text primary key
);

create or replace function is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from app_admins where email = auth.jwt() ->> 'email');
$$;

-- Akun Instagram yang terhubung (satu baris). Token TIDAK pernah dibaca dashboard.
create table if not exists ig_account (
  id int primary key default 1 check (id = 1),
  ig_user_id text not null,
  username text not null,
  access_token text not null,
  token_expires_at timestamptz,
  token_refreshed_at timestamptz default now(),
  updated_at timestamptz default now()
);

-- View aman untuk dashboard (tanpa token)
create or replace view ig_account_public
with (security_invoker = false) as
  select ig_user_id, username, token_expires_at, token_refreshed_at, updated_at
  from ig_account where is_admin();

-- Aturan automasi
create table if not exists automations (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  active boolean not null default true,
  -- null = berlaku untuk 5 post terbaru (maks 7 hari terakhir)
  media_id text,
  media_caption text,
  media_permalink text,
  media_thumb text,
  -- kosong = semua komen dianggap cocok
  keywords text[] not null default '{}',
  match_mode text not null default 'contains' check (match_mode in ('contains','exact')),
  public_replies text[] not null default '{}',
  dm_opening text not null,
  dm_button_label text not null default 'Kirim link-nya 🔗',
  require_follow boolean not null default true,
  follow_prompt text not null default 'Eh, kayaknya kamu belum follow. Follow dulu ya, terus tap tombol di bawah 👇',
  follow_button_label text not null default 'Udah follow ✅',
  link_message text not null,
  max_follow_checks int not null default 3,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Satu baris per komen yang cocok (log + state machine)
create table if not exists leads (
  id uuid primary key default gen_random_uuid(),
  automation_id uuid references automations(id) on delete cascade,
  media_id text not null,
  comment_id text not null unique,
  comment_text text,
  comment_at timestamptz,
  commenter_id text,          -- IG user id dari komentar
  commenter_username text,
  igsid text,                 -- Instagram-scoped id (dari respon private reply)
  status text not null default 'new' check (status in (
    'new',            -- komen cocok, belum diproses
    'dm_sent',        -- private reply terkirim, nunggu user tap/bales
    'not_following',  -- user bales tapi belum follow, nunggu "udah follow"
    'link_sent',      -- selesai
    'expired',        -- user nggak bales dalam 24 jam / batas cek habis
    'skipped',        -- dilewati (duplikat user, dll.)
    'error'
  )),
  public_reply_sent boolean default false,
  follow_checks int not null default 0,
  last_out_at timestamptz,    -- kapan terakhir kita kirim DM
  last_in_at timestamptz,     -- kapan terakhir user bales
  error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists leads_status_idx on leads(status);
create index if not exists leads_auto_idx on leads(automation_id);
-- 1 orang cuma diproses 1x per automasi (biar nggak spam kalau dia komen berkali-kali)
create unique index if not exists leads_one_per_user
  on leads(automation_id, commenter_id) where status <> 'skipped';

-- Log teknis singkat (buat debugging)
create table if not exists run_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  level text not null default 'info',
  message text not null,
  detail jsonb
);

-- RLS: semua tabel cuma bisa diakses admin. ig_account sama sekali tidak bisa dibaca client.
alter table app_admins enable row level security;
alter table ig_account enable row level security;
alter table automations enable row level security;
alter table leads enable row level security;
alter table run_log enable row level security;

drop policy if exists admin_all_automations on automations;
create policy admin_all_automations on automations for all to authenticated
  using (is_admin()) with check (is_admin());

drop policy if exists admin_read_leads on leads;
create policy admin_read_leads on leads for select to authenticated using (is_admin());

drop policy if exists admin_read_log on run_log;
create policy admin_read_log on run_log for select to authenticated using (is_admin());

drop policy if exists admin_self on app_admins;
create policy admin_self on app_admins for select to authenticated using (is_admin());

grant select on ig_account_public to authenticated;
revoke all on ig_account from anon, authenticated;

-- updated_at otomatis
create or replace function touch_updated_at() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end; $$;

drop trigger if exists t_automations_touch on automations;
create trigger t_automations_touch before update on automations
  for each row execute function touch_updated_at();
drop trigger if exists t_leads_touch on leads;
create trigger t_leads_touch before update on leads
  for each row execute function touch_updated_at();

-- Bersihin run_log yang lebih dari 14 hari
create or replace function prune_run_log() returns void language sql as $$
  delete from run_log where at < now() - interval '14 days';
$$;
