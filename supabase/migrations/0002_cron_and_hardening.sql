-- Sudah diterapkan di project ig-autodm (fharqxrkwmozdmznzsje). Simpan buat arsip.
create table if not exists app_config (key text primary key, value text not null);
alter table app_config enable row level security;
revoke all on app_config from anon, authenticated;
insert into app_config(key, value)
values ('cron_secret', replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''))
on conflict (key) do nothing;

select cron.schedule('ig-autodm-tick', '* * * * *', $$
  select net.http_post(
    url := 'https://fharqxrkwmozdmznzsje.supabase.co/functions/v1/tick',
    headers := jsonb_build_object('Content-Type','application/json',
      'x-cron-secret', (select value from public.app_config where key = 'cron_secret')),
    body := '{}'::jsonb, timeout_milliseconds := 55000);
$$);
select cron.schedule('ig-autodm-prune', '17 3 * * *', $$ select public.prune_run_log(); $$);

drop view if exists ig_account_public;
grant select (ig_user_id, username, token_expires_at, token_refreshed_at, updated_at) on ig_account to authenticated;
drop policy if exists admin_read_account on ig_account;
create policy admin_read_account on ig_account for select to authenticated using (is_admin());
create view ig_account_public with (security_invoker = true) as
  select ig_user_id, username, token_expires_at, token_refreshed_at, updated_at from ig_account;
revoke all on ig_account_public from anon;
grant select on ig_account_public to authenticated;
revoke execute on function is_admin() from public, anon;
grant execute on function is_admin() to authenticated;
drop extension if exists pg_net;
create extension pg_net schema extensions;
