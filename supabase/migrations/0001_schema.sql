-- Fire Leads v2 — schema, RLS, seeds (Task 1).
-- RLS posture: anon reads ZERO rows from every table; authenticated gets
-- SELECT only; all writes go through edge functions (service role).

-- ---------------- tables ----------------

create table if not exists agencies (
  id          text primary key,              -- PulsePoint agency id (as the API spells it)
  name        text not null,
  timezone    text not null default 'America/Los_Angeles',
  enabled     boolean not null default false
);

create table if not exists incidents (
  pulsepoint_id text primary key,
  agency_id     text not null references agencies(id),
  call_type     text not null,
  tier          int  not null,
  type_history  jsonb not null default '[]',
  address       text,
  city          text,
  lat           float8,
  lon           float8,
  units         jsonb not null default '[]',
  unit_count    int  not null default 0,
  received_at   timestamptz,
  closed_at     timestamptz,
  duration_min  int,
  score         int,
  traceable     boolean not null default false,
  first_seen_at timestamptz not null default now(),   -- immutable (never updated on upsert)
  last_seen_at  timestamptz,
  raw           jsonb
);
create index if not exists incidents_received_idx on incidents (received_at desc);
create index if not exists incidents_tier_score_idx on incidents (tier, score desc);
create index if not exists incidents_addr_idx on incidents (upper(address));

create table if not exists poll_runs (
  id             bigint generated always as identity primary key,
  run_at         timestamptz not null default now(),
  agency_id      text,
  ok             boolean not null,
  incident_count int not null default 0,
  error          text
);
create index if not exists poll_runs_run_at_idx on poll_runs (run_at desc);

-- owners cache (carried from v1; extra columns for the leads_day join + flags)
create table if not exists owners (
  address_key   text primary key,            -- num|street|unit|city|state|zip (upper)
  match_address text,                         -- upper("<num> <street>") to join incidents
  name          text,
  phone         text,
  dnc           boolean not null default false,
  litigator     boolean not null default false,
  payload       jsonb,
  traced_at     timestamptz not null default now()
);
create index if not exists owners_match_idx on owners (match_address);
create index if not exists owners_traced_idx on owners (traced_at desc);

create table if not exists config (
  key   text primary key,
  value jsonb not null
);

-- ---------------- leads_day view ----------------
-- Tier is filtered by the client; the view exposes both tiers with the LA-day bucket
-- and a best-effort owner-cache join (authoritative owner data comes from live trace).

create or replace view leads_day
with (security_invoker = on) as
select
  i.pulsepoint_id, i.agency_id, i.call_type, i.type_history, i.tier,
  i.address, i.city, i.lat, i.lon, i.unit_count, i.duration_min, i.score, i.traceable,
  i.received_at, i.closed_at,
  (i.received_at at time zone 'America/Los_Angeles')::date as day,
  o.name      as owner_name,
  o.phone     as owner_phone,
  o.dnc       as owner_dnc,
  o.litigator as owner_litigator,
  o.traced_at
from incidents i
left join owners o on o.match_address = upper(i.address);

-- ---------------- RLS ----------------

alter table agencies  enable row level security;
alter table incidents enable row level security;
alter table poll_runs enable row level security;
alter table owners    enable row level security;
alter table config    enable row level security;

-- Reads are gated to allowlisted users (config.trace_allowed_user_ids), not just
-- "any authenticated user". Empty allowlist => nobody reads => safe default even
-- if public sign-ups are left on. anon has no policy => anon reads nothing.
create or replace function is_lead_viewer() returns boolean
language sql security definer stable set search_path = public as $$
  select coalesce((select value from config where key = 'trace_allowed_user_ids'), '[]'::jsonb)
         ? (auth.uid())::text;
$$;
revoke all on function is_lead_viewer() from public;
grant execute on function is_lead_viewer() to authenticated;

create policy sel_agencies  on agencies  for select to authenticated using (is_lead_viewer());
create policy sel_incidents on incidents for select to authenticated using (is_lead_viewer());
create policy sel_poll_runs on poll_runs for select to authenticated using (is_lead_viewer());
create policy sel_owners    on owners    for select to authenticated using (is_lead_viewer());
-- config: no authenticated policy (service role only; the frontend never reads it).

grant select on leads_day to authenticated;

-- ---------------- seeds ----------------

insert into config (key, value) values
  ('capture_tier1', '["SF","RF","CF","WSF","WRF","WCF","WF","AF","CHIM","ELF","EX","SC","TCS"]'),
  ('capture_tier2', '["FA","SI","SD","WFA","FL","WE"]'),
  ('score_weights', '{"base":{"confirmed":50,"plainFire":40,"otherTier1":20,"tier2":5},"confirmedCodes":["WSF","WRF","WCF","WF"],"plainFireCodes":["SF","RF","CF"],"perUnit":3,"unitCap":30,"perDurationBucket":1,"durationBucketMin":6,"durationCap":20,"quickClearMaxMin":15,"quickClearMaxUnits":2}'),
  ('thresholds', '{"hot":70,"warm":40}'),
  ('trace_daily_cap', '50'),
  ('trace_allowed_user_ids', '[]')
on conflict (key) do nothing;

-- Agencies: placeholder rows, DISABLED. Fill real PulsePoint agency ids (as the
-- API spells them) into id + set enabled=true once sanctioned access is in place
-- (docs/agencies.md, Task 0 Step 1). EMS1384 is LAFD per the spike default.
insert into agencies (id, name, enabled) values
  ('EMS1384', 'LAFD (citywide)', false),
  ('LAFD_CENTRAL_PLACEHOLDER', 'LAFD Central Bureau', false),
  ('LAFD_SOUTH_PLACEHOLDER',   'LAFD South Bureau', false),
  ('LAFD_VALLEY_PLACEHOLDER',  'LAFD Valley Bureau', false),
  ('LAFD_WEST_PLACEHOLDER',    'LAFD West Bureau', false),
  ('LACOFD_DIV1_PLACEHOLDER',  'LA County FD Division 1', false),
  ('LACOFD_DIV2_PLACEHOLDER',  'LA County FD Division 2', false),
  ('LACOFD_DIV3_PLACEHOLDER',  'LA County FD Division 3', false),
  ('LACOFD_DIV4_PLACEHOLDER',  'LA County FD Division 4', false),
  ('LACOFD_DIV5_PLACEHOLDER',  'LA County FD Division 5', false),
  ('LACOFD_DIV6_PLACEHOLDER',  'LA County FD Division 6', false),
  ('LACOFD_DIV7_PLACEHOLDER',  'LA County FD Division 7', false),
  ('LACOFD_DIV8_PLACEHOLDER',  'LA County FD Division 8', false),
  ('LACOFD_DIV9_PLACEHOLDER',  'LA County FD Division 9', false)
on conflict (id) do nothing;
