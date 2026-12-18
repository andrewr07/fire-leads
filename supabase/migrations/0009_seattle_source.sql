-- Add Seattle Fire Department as a second free, real-time feed source.
-- Data: data.seattle.gov Socrata dataset kzjm-xkqj (SODA), handled by
-- functions/poll/seattle_fire.ts. Seattle is America/Los_Angeles (same as LAFD),
-- so the leads_day PT bucketing is already correct — no view change needed.
-- The poll function routes each enabled agency id to its adapter (FEEDS map).

insert into agencies (id, name, timezone, enabled)
values ('SEATTLE_FIRE', 'Seattle Fire Department', 'America/Los_Angeles', true)
on conflict (id) do update
  set enabled = excluded.enabled,
      name = excluded.name,
      timezone = excluded.timezone;
