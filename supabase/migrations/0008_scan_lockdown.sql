-- Audit fix (HIGH): the `scan` edge function spends money per call (Broadcastify
-- credits, billed per record, + Whisper transcription), so it must not be publicly
-- invocable. It is gated on a shared secret sent as the `x-scan-secret` header.
-- The value lives in config (service-role-only via RLS) and is generated here so
-- it never appears in git. The function fails CLOSED: no/empty secret = locked.
--
-- Any cron (or caller) that invokes scan MUST send the header, reading the secret
-- from config, e.g.:
--   headers := jsonb_build_object(
--     'Content-Type', 'application/json',
--     'x-scan-secret', (select value #>> '{}' from config where key = 'scan_trigger_secret'))
insert into config (key, value)
values (
  'scan_trigger_secret',
  to_jsonb(replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''))
)
on conflict (key) do nothing;
