-- Fire Leads v2 — scheduling + staleness RPC (Task 5).
--
-- PRE-REQ (run once, NOT committed — created at deploy time):
--   select vault.create_secret('https://<ref>.supabase.co/functions/v1/poll', 'poll_url');
--   select vault.create_secret('<anon/publishable key>', 'anon_key');
-- The cron reads both from Vault by name, so no value lives in git. The anon key
-- is public (RLS protects all data); it only satisfies the functions gateway.
-- The `poll` function runs with verify_jwt = false (it fetches a public feed and
-- upserts; it holds no secret of its own) and reads SUPABASE_SERVICE_ROLE_KEY,
-- which Supabase injects into the function automatically.

create extension if not exists pg_cron;
create extension if not exists pg_net;

-- Staleness dead-man's switch for the console banner.
create or replace function last_ok_poll()
returns timestamptz
language sql
security definer
set search_path = public
as $$
  select max(run_at) from poll_runs where ok = true;
$$;

revoke all on function last_ok_poll() from public;
grant execute on function last_ok_poll() to authenticated;

-- 15-minute poll. Unschedule first so re-applying is idempotent.
select cron.unschedule('poll-every-15m')
where exists (select 1 from cron.job where jobname = 'poll-every-15m');

select cron.schedule(
  'poll-every-15m',
  '*/15 * * * *',
  $cron$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'poll_url'),
    headers := jsonb_build_object(
      'apikey', (select decrypted_secret from vault.decrypted_secrets where name = 'anon_key'),
      'Content-Type', 'application/json'
    ),
    body := '{}'::jsonb
  );
  $cron$
);
