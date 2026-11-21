-- Multi-market expansion under a Broadcastify-approved multi-metro license.
-- Adds Flint (Genesee Co, MI), Toledo (Lucas Co, OH), and Youngstown (Mahoning
-- Co, OH). All three verified on Broadcastify Calls (tagId 3 Fire Dispatch,
-- Nov 2026): Genesee 12 groups, Lucas 10, Mahoning 5.
--
-- Agency rows exist only for the incidents FK; enabled=false so the LAFD `poll`
-- loop (which iterates enabled agencies) never touches them. The scan function
-- reads its county list from code (COUNTIES), so no config row is needed; each new
-- county is absent from scanner_cursors and starts fresh (last 30 min) on run 1.
insert into agencies (id, name, enabled) values
  ('FLINT_FIRE',      'Genesee County / Flint fire dispatch (scanner+AI)',       false),
  ('TOLEDO_FIRE',     'Lucas County / Toledo fire dispatch (scanner+AI)',        false),
  ('YOUNGSTOWN_FIRE', 'Mahoning County / Youngstown fire dispatch (scanner+AI)', false)
on conflict (id) do nothing;
