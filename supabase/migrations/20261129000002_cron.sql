-- Scheduled jobs (Supabase Cron = pg_cron + pg_net). Secrets are read from Vault:
--   select vault.create_secret('https://<project-ref>.supabase.co', 'project_url');
--   select vault.create_secret('<same value as CRON_SECRET function secret>', 'cron_secret');
-- All times UTC. US close is 20:00 UTC (EDT) / 21:00 UTC (EST); 13:00 ET on early-close days.
-- The function itself resolves the correct NY session (DST, holidays, half days) and is idempotent,
-- so the extra runs act as retries and are no-ops once a session succeeded.
create extension if not exists pg_cron;
create extension if not exists pg_net;

create or replace function public.invoke_edge(fn text, payload jsonb default '{}'::jsonb) returns bigint
language sql security definer set search_path = public as $$
  select net.http_post(
    url     := (select decrypted_secret from vault.decrypted_secrets where name = 'project_url') || '/functions/v1/' || fn,
    headers := jsonb_build_object('Content-Type','application/json',
                 'Authorization','Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')),
    body    := payload,
    timeout_milliseconds := 120000);
$$;
revoke all on function public.invoke_edge(text, jsonb) from public, anon, authenticated;

select cron.schedule('lr-daily-main',   '15 22 * * 1-5', $$ select public.invoke_edge('daily-update') $$);
select cron.schedule('lr-daily-retry1', '45 23 * * 1-5', $$ select public.invoke_edge('daily-update') $$);
select cron.schedule('lr-daily-retry2', '30 2 * * 2-6',  $$ select public.invoke_edge('daily-update') $$);
-- Watchdog: alerts if no successful session in 2 trading days (handled inside the function)
select cron.schedule('lr-watchdog',     '0 14 * * 1-5',  $$ select public.invoke_edge('daily-update', '{"mode":"watchdog"}') $$);
