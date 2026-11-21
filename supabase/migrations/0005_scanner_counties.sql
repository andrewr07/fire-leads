-- Multi-county scanner: add Rockford-area neighbours that carry Fire Dispatch on
-- Broadcastify Calls. Verified Nov 2026 (tagId 3): Winnebago 4 groups, DeKalb 2,
-- Boone 1. Ogle (661) and Stephenson (679) carry no Fire-Dispatch-tagged group on
-- Calls, so they are excluded (they'd need own receivers).
--
-- Agency rows exist only for the incidents FK; enabled=false so the LAFD `poll`
-- loop (which iterates enabled agencies) never touches them.
insert into agencies (id, name, enabled) values
  ('BOONE_FIRE',  'Boone County fire dispatch (scanner+AI)',  false),
  ('DEKALB_FIRE', 'DeKalb County fire dispatch (scanner+AI)', false)
on conflict (id) do nothing;

-- Per-county cursors ({ "<ctid>": "<unix ts>" }) replace the single scanner_cursor.
-- Seed Winnebago (691) from its existing cursor so it resumes without re-scanning;
-- Boone/DeKalb are absent here and start fresh (last 30 min) on their first run.
insert into config (key, value)
values (
  'scanner_cursors',
  jsonb_build_object('691', coalesce((select value from config where key = 'scanner_cursor'), 'null'::jsonb))
)
on conflict (key) do nothing;
