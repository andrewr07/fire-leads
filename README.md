# Fire Leads v2

Real-time fire-dispatch → daily restoration-lead console. Free public feeds
(Supabase cron + Deno edge fn) → scored `incidents` → login-gated static console
with skip-trace and CSV export.

**Live free feed sources (both license-clean, no key, meant for polling):**
- **Los Angeles** — LAFD official incident RSS (`lafd.org/alerts-rss.xml`),
  `functions/poll/lafd_rss.ts`. Carries apparatus counts → full severity scoring.
- **Seattle** — SFD "Real-Time Fire 911 Calls" open data (Socrata `kzjm-xkqj`),
  `functions/poll/seattle_fire.ts`. Captures structure/residential/commercial/
  chimney/garage fires. NOTE: this feed has no apparatus count or close time, so
  Seattle fires score on the type base only (~Cold/Warm) — tune base weights in the
  `config` table if they should rank higher.

The `poll` function routes each **enabled** agency (DB `agencies` table) to its
adapter via the `FEEDS` map; adding a city = one adapter + one enabled agency row.
A `{ "window_hours": N }` body on `poll` backfills a wider window (Seattle only;
cron omits it → 24h). Validated
end-to-end on live data (`deno run -A scripts/demo_live.ts`). The PulsePoint
module (`pulsepoint.ts`) remains as an alternate seam but is unused: PulsePoint's
terms forbid extraction for this use.

Spec: [`fire-leads-v2-design.md`](fire-leads-v2-design.md) ·
Plan: [`docs/superpowers/plans/2026-11-15-fire-leads-v2.md`](docs/superpowers/plans/2026-11-15-fire-leads-v2.md)

## LIVE (deployed 2026-11-15)

- **Console:** https://gabe-lead.vercel.app
- **Supabase project:** `fire-leads` (ref `kqbqfqzrtiaevdrdiopq`, us-west-1)
- **Backend proven:** the `poll` function fetched LAFD live and wrote real scored
  structure-fire leads into `incidents`; `trace` deployed (dormant, no token);
  `poll-every-15m` cron scheduled; RLS gates reads to the allowlist.

**Two owner steps to start using it:**
1. **Create your login.** Supabase dashboard → Authentication → Users → *Add user* →
   `androbe07@gmail.com`, set your own password, tick *Auto Confirm*. (The app has no
   public sign-up; you set the password, never me.) Then run in the SQL editor:
   `update config set value = jsonb_build_array((select id::text from auth.users where email='androbe07@gmail.com')) where key='trace_allowed_user_ids';`
   — this allowlists you so `leads_day` returns rows. (Until then, reads return nothing: safe default.)
2. **(When ready) Tracerfy.** Set function secret `TRACERFY_TOKEN` and confirm the
   `traceProvider()` endpoint/field mapping; trace shows "unavailable" until then.

## Status

Code complete and tested (43 Deno tests green; both edge functions type-check;
console boot-smoked; pipeline validated on the live LAFD feed).

**Collection runs by default on the LAFD feed** once deployed — the `poll`
function fetches `lafd.org/alerts-rss.xml`, scores, and upserts. Set
`COLLECTION_ENABLED=false` as an ops kill switch to pause it.

**One thing stays dormant and gated on you: Tracerfy trace.** Dormant until
`TRACERFY_TOKEN` is set; the console shows "trace unavailable — token not
configured". Confirm the `traceProvider()` endpoint/field mapping against the v1
source before enabling.

## Layout

- `supabase/functions/poll/` — `pulsepoint.ts` (wire format, the only module that
  knows it), `scoring.ts`, `config.ts`, `poll_core.ts` (tested orchestration),
  `index.ts` (serve wrapper).
- `supabase/functions/trace/` — `gate.ts` (tested auth/cap logic), `index.ts`.
- `supabase/migrations/` — `0001_schema.sql`, `0002_cron.sql`.
- `web/` — static console (`index.html`, `app.js`, `csv.js`).
- `fixtures/pulsepoint/` — decoded-payload fixtures for the contract tests.

Run tests: `deno test -A`

## Scanner+AI ingest — Rockford/Winnebago expansion (built, not yet live)

Second data source for markets without an open feed. The `scan` edge function polls
**Broadcastify Calls** (confirmed to carry Winnebago County "Fire Dispatch":
Harlem-Roscoe 155.4375, North Park/Loves Park 154.325, Rockton 154.8525, etc. — covers
Roscoe, Rockton, Loves Park, Machesney Park), transcribes each call (Whisper), extracts
the dispatched type/address/units (`scanner_extract.ts`), and upserts fire leads into the
same `incidents` table via the same scoring path. Dedup collapses the many transmissions of
one fire to one row (agency+Central-day+address).

- Pure, tested core: `scanner_extract.ts`, `scanner_ingest.ts`.
- `scan/index.ts` is **safe-by-default dormant** (503 until keys set). Two integration
  points are built to the docs but UNVERIFIED until first live run: the Broadcastify Calls
  list endpoint and the Whisper call (same situation Tracerfy was in).
- Not covered by this node: Rockford city fire + Cherry Valley (own channels), Freeport
  (Stephenson County — no Calls node). Those need an SDR phase.

**Go live:** apply `0004_scanner_source.sql`; deploy `scan` (bundle the shared poll/ modules);
set secrets `BROADCASTIFY_CALLS_API_KEY`, `OPENAI_API_KEY`, `BROADCASTIFY_FIRE_GROUP`; schedule
a cron to hit `scan` every few minutes; verify the two integration points on the first run.

## Deploy runbook (needs your Supabase + Vercel accounts)

1. **Create** Supabase project `fire-leads` (us-west-1). Record the ref.
2. **Apply** `0001_schema.sql`, `0002_cron.sql`, then `0003_lafd_source.sql`
   (the last enables the single `LAFD` source row).
3. **RLS proof:** with the anon key and no JWT, `GET /rest/v1/incidents` (and every
   table) must return empty/401 — zero rows.
4. **Auth:** disable public sign-ups; create the owner user (`androbe07@gmail.com`,
   password set by you via reset email). Put that user's id into the config row
   `trace_allowed_user_ids`.
5. **Deploy** both edge functions (`verify_jwt` on). Collection starts on the next
   cron tick — no flag needed. Set `TRACERFY_TOKEN` only when ready.
6. **Cron secrets (Vault):** `project_url` and `service_role_key` (see 0002 header).
7. **Frontend:** copy `web/config.sample.js` → `web/config.js` (SUPABASE_URL + anon
   key), deploy `web/` to the `gabe-lead` Vercel project.
8. **(Optional) more coverage:** LAFD-city only today. LA County FD / other feeds
   can be added as more sources behind the same seam later.
9. **Owners cache (optional):** restore the paused v1 project `loss-intake-console`
   and copy `owners` rows (on conflict do nothing).

## Acceptance (design doc) — current state

- Schema, RLS, scoring, CSV safety, staleness RPC, console: **built + tested.**
- Live data source (LAFD RSS → parse → score → rank): **validated** on real data.
- 48-h unattended soak, live-lead-in-console, trace round-trip: **pending deploy**
  (needs the Supabase/Vercel stack stood up; Tracerfy also needs the token).
