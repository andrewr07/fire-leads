-- Scanner+AI source: Winnebago County fire dispatch via Broadcastify Calls.
-- The `scan` edge function uses agency_id 'WINNEBAGO_FIRE' directly; the row
-- exists only for the incidents FK. enabled=false so the LAFD `poll` loop (which
-- iterates enabled agencies) never touches it.

insert into agencies (id, name, enabled)
values ('WINNEBAGO_FIRE', 'Winnebago County fire dispatch (scanner+AI)', false)
on conflict (id) do nothing;

-- Scanner state + config.
insert into config (key, value) values
  ('scanner_cursor', 'null'::jsonb),
  ('scanner_default_city', '"Rockford"'::jsonb)
on conflict (key) do nothing;
