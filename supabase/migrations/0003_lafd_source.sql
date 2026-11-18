-- Live source = LAFD's official public RSS feed (single citywide source).
-- The poll loops enabled agencies; exactly one enabled row => the feed is polled
-- once per cycle. incidents.agency_id references this row.

insert into agencies (id, name, enabled)
values ('LAFD', 'LAFD (citywide, official RSS)', true)
on conflict (id) do update set enabled = true, name = excluded.name;

-- Keep the PulsePoint-era placeholder rows disabled.
update agencies set enabled = false where id <> 'LAFD';
