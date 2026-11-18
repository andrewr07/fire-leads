# Fire Leads v2 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rebuild the fire-restoration lead tool around real-time LAFD/LA County fire dispatch data: a 24/7 PulsePoint poller feeding a login-protected daily lead console with severity scoring, Tracerfy skip-trace, and CSV export.

**Architecture:** A Supabase project holds the schema and two Deno edge functions — `poll` (cron, every 15 min, fetches 13 PulsePoint agency feeds, filters to fire types, scores, upserts) and `trace` (Tracerfy lookup, cached, auth-gated). A static no-framework frontend on the existing `gabe-lead` Vercel project renders the daily ranked lead list.

**Tech Stack:** Supabase (Postgres, RLS, pg_cron + pg_net, Edge Functions/Deno), vanilla JS + `@supabase/supabase-js` v2 via CDN, Vercel static hosting, Tracerfy API.

**Spec:** `../../../fire-leads-v2-design.md` (repo root: `fire-leads-v2-design.md`)

## Global Constraints

- All secrets (Tracerfy token, service-role key) live only in edge function secrets; the browser gets only the anon key + user JWT.
- RLS: `anon` role reads **zero** rows from every table; `authenticated` gets SELECT only on `incidents`, `agencies`, `poll_runs`, `owners`, `config`; all writes go through edge functions (service role).
- Public sign-ups disabled; exactly one user (the owner) at launch.
- Capture list, score weights, thresholds (Hot ≥ 70, Warm 40–69), trace cap (50/day) live in the `config` table, not code.
- All day-bucketing in `America/Los_Angeles`; all stored timestamps UTC (`timestamptz`).
- Poll cadence 15 min; agencies fetched sequentially with ~1s spacing; one agency's failure never aborts the others.
- PulsePoint fetch/decode isolated in `supabase/functions/poll/pulsepoint.ts` — nothing else may know the wire format.
- CSV export escapes cells starting with `=`, `+`, `-`, `@` by prefixing `'`.
- Tier 1 capture codes: `SF RF CF WSF WRF WCF WF AF CHIM ELF EX SC TCS`. Tier 2: `FA SI SD WFA FL WE`. All other codes dropped.
- Score: base (Confirmed `W*` fire = 50; `SF/RF/CF` = 35; `AF/CHIM/ELF/TCS/EX/SC` = 20; Tier 2 = 5) + 3/unit (cap +30) + 1 per 6 min duration (cap +20); halve if closed < 15 min with ≤ 2 units; clamp 0–100.

## Review Focus

- Freeway/placeholder addresses (`1490 SB 405 FWY`, `57 UCLA XX`): row renders, Trace disabled, marked untraceable → test in Task 7.
- One agency feed returns garbage/HTTP error: other 12 still processed, failure logged → test in Task 4.
- Incident re-typed mid-life (`SI` → `SF`): moves to Tier 1, `type_history` keeps both → test in Task 4.
- Incident received 11:50 PM PST lands on that LA calendar day, not UTC's next day → test in Task 3.
- CSV cell `=HYPERLINK(...)` in an owner name opens inert in Excel → test in Task 7.

---

### Task 0: De-risk spike — programmatic PulsePoint access (throwaway)

**Files:**
- Create: `spike/fetch_one.ts` (throwaway, committed for reference)
- Create: `fixtures/pulsepoint/<agency>.decoded.json` (2–3 real captured payloads)
- Create: `docs/agencies.md` (the 13 agency IDs as the API spells them)

**Interfaces:**
- Produces: fixture files used by Task 3's contract tests; `docs/agencies.md` consumed by Task 2 seed data; a go/no-go decision and the chosen decode approach (wrap `npm:pulsepoint` vs. minimal port), recorded at the top of `docs/agencies.md`.

- [ ] **Step 1: Discover agency IDs.** Open `web.pulsepoint.org`, select each of: LAFD Central/South/Valley/West, LA County FD Div 1–9; record each `agency_id` from the network tab's incident request. Write all 13 to `docs/agencies.md`.
- [ ] **Step 2: Fetch + decode one agency programmatically.** In `spike/fetch_one.ts` (Deno), using `npm:pulsepoint` if it runs under Deno, else porting its decode (the response is encrypted JSON; the package README documents `getIncidents(agencyId)`), fetch LAFD Central and print decoded incidents.
- [ ] **Step 3: Verify output.** Run: `deno run -A spike/fetch_one.ts`. Expected: ≥ 1 incident with a street address, a known call-type code from the spec's list, received timestamp, and a units array. Cross-check 2–3 incidents against the live web app by eye.
- [ ] **Step 4: Capture fixtures.** Save two decoded payloads (one with an active fire-type incident if available, one ordinary) under `fixtures/pulsepoint/`. Strip nothing — real shapes only.
- [ ] **Step 5: Gate.** If decode cannot be made to work: STOP the plan, report, revisit approach (Citizen API) per spec. Otherwise commit: `git add -A && git commit -m "spike: pulsepoint fetch/decode proven, fixtures captured"`.

### Task 1: Repo scaffold + Supabase project

**Files:**
- Create: `supabase/migrations/0001_schema.sql`, `.gitignore`, `README.md`
- Create: Supabase project `fire-leads` (via MCP/dashboard), org's existing free org

**Interfaces:**
- Produces: tables `agencies(id text pk, name text, enabled bool default true)`, `incidents(pulsepoint_id text pk, agency_id text refs agencies, call_type text, tier int, type_history jsonb default '[]', address text, city text, lat float8, lon float8, units jsonb default '[]', unit_count int default 0, received_at timestamptz, closed_at timestamptz, duration_min int, score int, traceable bool, first_seen_at timestamptz default now(), last_seen_at timestamptz, raw jsonb)`, `poll_runs(id bigint identity pk, run_at timestamptz default now(), agency_id text, ok bool, incident_count int, error text)`, `owners(...)` (exact v1 DDL: `address_key` unique + all columns the v1 `trace` function upserts), `config(key text pk, value jsonb)`.
- Produces: view `leads_day` — Tier 1 incidents with `day` = `(received_at at time zone 'America/Los_Angeles')::date`, joined `owners` summary (name, first phone, traced_at) on address match.
- Produces: seeded `config` rows: `capture_tier1`, `capture_tier2`, `score_weights`, `thresholds`, `trace_daily_cap` (50), and seeded `agencies` from `docs/agencies.md`.

- [ ] **Step 1: `git init`**, scaffold dirs, commit skeleton.
- [ ] **Step 2: Create Supabase project `fire-leads`** (us-west-1). Record project ref in `README.md`.
- [ ] **Step 3: Write `0001_schema.sql`** with the tables/view/seeds above, RLS enabled on every table: no policies for `anon`; `authenticated` SELECT-only policies on the five tables + view.
- [ ] **Step 4: Apply migration** (MCP `apply_migration`). Expected: success; `list_tables` shows all five.
- [ ] **Step 5: RLS proof.** With the project's anon key and no JWT, `GET /rest/v1/incidents?select=*` and same for all tables. Expected: empty array or 401 for every one — zero rows readable.
- [ ] **Step 6: Disable public sign-ups** (auth settings) and create the owner's user (email `androbe07@gmail.com`, password set by owner via reset email — never typed by Claude).
- [ ] **Step 7: Commit** `feat: schema, RLS, seeds, project setup`.

### Task 2: PulsePoint client module

**Files:**
- Create: `supabase/functions/poll/pulsepoint.ts`
- Test: `supabase/functions/poll/pulsepoint_test.ts`

**Interfaces:**
- Produces: `type RawIncident = { id: string; type: string; address: string | null; city: string | null; lat: number | null; lon: number | null; receivedAt: string; closedAt: string | null; units: { id: string; status: string | null }[] }`
- Produces: `fetchAgencyIncidents(agencyId: string): Promise<RawIncident[]>` (active + recent combined) and `decodePayload(raw: unknown): RawIncident[]` (pure, fixture-testable).

- [ ] **Step 1: Write failing contract tests** in `pulsepoint_test.ts` against Task 0 fixtures: `decodePayload_returns_incidents_with_required_fields` (every incident has non-empty `id`, `type`, parseable `receivedAt`), `decodePayload_preserves_units` (fixture's known unit count matches), `decodePayload_tolerates_missing_address` (no throw; address null).
- [ ] **Step 2: Run** `deno test supabase/functions/poll/pulsepoint_test.ts`. Expected: FAIL (module missing).
- [ ] **Step 3: Implement** `pulsepoint.ts` using the approach Task 0 chose. `fetchAgencyIncidents` = fetch + `decodePayload`.
- [ ] **Step 4: Run tests.** Expected: PASS.
- [ ] **Step 5: Live smoke:** `deno run -A` a 5-line script calling `fetchAgencyIncidents` for LAFD Central. Expected: ≥ 1 incident printed.
- [ ] **Step 6: Commit** `feat: pulsepoint client with fixture contract tests`.

### Task 3: Normalization + scoring (pure logic)

**Files:**
- Create: `supabase/functions/poll/scoring.ts`
- Test: `supabase/functions/poll/scoring_test.ts`

**Interfaces:**
- Consumes: `RawIncident` from Task 2.
- Produces: `type ScoredIncident = RawIncident & { tier: 1 | 2; score: number; durationMin: number | null; unitCount: number; traceable: boolean }`
- Produces: `classify(type: string, cfg: Config): 1 | 2 | null` (null = drop), `scoreIncident(i: RawIncident, tier: 1 | 2, cfg: Config): number`, `isTraceable(address: string | null): boolean`, `laDay(iso: string): string` (YYYY-MM-DD in America/Los_Angeles — used only in tests to pin the SQL view's semantics; the view does the real bucketing).

- [ ] **Step 1: Write failing tests** with the spec's exact numbers: `confirmed_fire_16_units_90min_is_hot` (WSF, 16 units, 90 min → score ≥ 70), `plain_sf_base_35`, `quickclear_two_units_halved` (SF, 2 units, 12 min → score = round((35+6+2)/2)), `vehicle_fire_dropped` (`VF` → classify null), `fire_alarm_is_tier2_score_low` (FA → tier 2, score < 40), `freeway_address_untraceable` (`1490 SB 405 FWY` → false), `ucla_placeholder_untraceable` (`57 UCLA XX` → false), `normal_address_traceable` (`4905 S WILTON PL` → true), `la_day_handles_midnight` (`2026-11-16T07:50:00Z` → `"2026-11-15"`).
- [ ] **Step 2: Run** `deno test .../scoring_test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** `isTraceable`: require a leading house number and reject streets matching `/\bFWY\b|\bXX\b|^(NB|SB|EB|WB)\b/` on the street part.
- [ ] **Step 4: Run tests.** Expected: PASS.
- [ ] **Step 5: Commit** `feat: capture classification and severity scoring`.

### Task 4: `poll` edge function

**Files:**
- Create: `supabase/functions/poll/index.ts`
- Test: `supabase/functions/poll/poll_test.ts`

**Interfaces:**
- Consumes: Tasks 2–3 modules; `agencies`, `config` tables.
- Produces: `runPoll(deps: { fetchAgency: typeof fetchAgencyIncidents; sb: SupabaseClient; now: () => Date }): Promise<{ perAgency: { agencyId: string; ok: boolean; count: number; error?: string }[] }>` — exported for tests; `Deno.serve` wrapper calls it with real deps. Upsert semantics: conflict on `pulsepoint_id`; `first_seen_at` immutable; `type_history` appended only when `call_type` changes; tier/score recomputed every poll until `closed_at` set.

- [ ] **Step 1: Write failing tests** with a stubbed `fetchAgency` and a stubbed `sb` (record calls): `one_agency_failure_does_not_stop_others` (agency 2 of 3 throws → agencies 1,3 upserted, poll_runs rows: ok,false,ok), `retype_appends_history` (same id arrives as SI then SF → update call has `call_type: "SF"` and type_history containing both), `non_capture_types_filtered` (VF/ME never reach upsert), `heartbeat_written_per_agency`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement** `runPoll` + serve wrapper (service-role client from env; sequential agencies, ~1s spacing; `verify_jwt` stays on — cron calls with service key).
- [ ] **Step 4: Run tests.** Expected: PASS.
- [ ] **Step 5: Deploy + live invoke once** (`supabase functions deploy poll` / MCP; invoke with service key). Expected: `poll_runs` gains 13 ok rows; `incidents` contains only capture-list types; spot-check one against the live web app.
- [ ] **Step 6: Commit** `feat: poll edge function with per-agency isolation`.

### Task 5: Scheduling + staleness

**Files:**
- Create: `supabase/migrations/0002_cron.sql`

**Interfaces:**
- Produces: pg_cron job `poll-every-15m` (`*/15 * * * *`) calling the `poll` function URL via `pg_net` with the service key from Vault; RPC `last_ok_poll()` returning `timestamptz` (SECURITY DEFINER, granted to `authenticated`) for the frontend banner.

- [ ] **Step 1: Write `0002_cron.sql`** (store service key in Vault, schedule job, define `last_ok_poll()`).
- [ ] **Step 2: Apply migration.** Expected: success.
- [ ] **Step 3: Verify live:** wait ≤ 15 min (or `cron.schedule` a one-off); `select count(*) from poll_runs where run_at > now() - interval '20 min'` ≥ 13. `select last_ok_poll()` returns recent timestamp.
- [ ] **Step 4: Commit** `feat: 15-min cron polling and staleness RPC`.

### Task 6: `trace` edge function (ported, hardened)

**Files:**
- Create: `supabase/functions/trace/index.ts` (port of v1 source — logic unchanged except hardening)
- Test: `supabase/functions/trace/trace_test.ts`

**Interfaces:**
- Consumes: `owners`, `config` tables; secrets `TRACERFY_TOKEN` (may be absent at launch).
- Produces: same request/response contract as v1 (`POST {num, street, unit?, city, state, zip, force?}` or `{addresses: [...]}` ≤ 25; response `{cached, hit, owner...}`), plus: 401 unless JWT user id ∈ `config.trace_allowed_user_ids`; 429 `{error: "daily trace cap reached"}` once > `trace_daily_cap` uncached Tracerfy calls in the current LA day (count rows in `owners` where `traced_at` in LA-today); 503 `{error: "trace unavailable — token not configured"}` when secret absent (console shows this verbatim).
- Produces: counts cached hits as free (no cap consumption, works without token).

- [ ] **Step 1: Write failing tests** for the pure gate logic (extract `checkAccess(userId, cfg)`, `checkCap(tracedTodayCount, cfg)`, exported): `unlisted_user_rejected`, `cap_blocks_at_51st`, `cached_lookup_bypasses_token_and_cap`.
- [ ] **Step 2: Run.** Expected: FAIL. **Step 3: Implement.** **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Deploy; live checks:** call with anon JWT → 401; with owner JWT and no token secret → 503 with exact message. Expected as stated.
- [ ] **Step 6: Commit** `feat: trace function with allowlist, daily cap, dormant mode`.

### Task 7: Console frontend

**Files:**
- Create: `web/index.html`, `web/app.js`, `web/csv.js`
- Test: `web/csv_test.ts` (Deno-testable pure module)

**Interfaces:**
- Consumes: supabase-js v2 (CDN) auth + `leads_day` view + `last_ok_poll()` + both edge functions.
- Produces: login screen (email+password, no sign-up link); day navigator (default: today + yesterday, LA time); lead rows: score pill (Hot/Warm/Cold), call type + history badge if re-typed, address (map link), units/duration, Trace button (disabled + "untraceable" when `traceable=false`; shows owner/phone/DNC/litigator after trace); staleness banner when `last_ok_poll()` > 2 h old; Tier 2 toggle (hidden by default); CSV download per day; one-line solicitation disclaimer with DNC/litigator legend.
- Produces: `csvEscape(cell: string): string` and `toCsv(rows: object[], cols: string[]): string` in `csv.js`.

- [ ] **Step 1: Write failing CSV tests:** `formula_prefixes_neutralized` (`=HYPERLINK("x")` → `'=HYPERLINK("x")`; same for `+ - @`), `quotes_doubled`, `crlf_safe`.
- [ ] **Step 2: Run** `deno test web/csv_test.ts`. Expected: FAIL. **Step 3: Implement `csv.js`.** **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Build `index.html` + `app.js`** per Produces (visual style: v1's clean panel look; no framework).
- [ ] **Step 6: Manual live check** (browser): log in as owner; yesterday/today lists render with scores sorted desc; an untraceable freeway incident renders with disabled Trace; banner absent while cron healthy.
- [ ] **Step 7: Deploy to the `gabe-lead` Vercel project** (replaces v1). Expected: live URL serves login; logged-out network calls return no data (verify in devtools).
- [ ] **Step 8: Commit** `feat: daily lead console` (deploy config included).

### Task 8: Owners-cache migration from v1 (conditional)

**Files:**
- Create: `scripts/migrate_owners.md` (procedure + record of outcome)

**Interfaces:**
- Consumes: old project `loss-intake-console` (paused, ref `itiuzcrvzupkhtltajot`); new `owners` table.

- [ ] **Step 1: Restore old project** (MCP `restore_project`). If restore fails/expired: record in `scripts/migrate_owners.md`, mark task complete (spec accepts the loss), skip to Step 4.
- [ ] **Step 2: Copy rows:** `select * from owners` on old → insert into new with `on conflict (address_key) do nothing`. Expected: new count ≥ old count distinct keys.
- [ ] **Step 3: Re-pause old project.**
- [ ] **Step 4: Commit** `chore: migrate v1 owners cache (or record unavailability)`.

### Task 9: Acceptance pass

**Files:** none new (fixes land where they belong).

- [ ] **Step 1: Security sweep (spec acceptance #4):** logged-out: every table via REST, both functions → 401/empty. Logged-in non-owner would be n/a (single user).
- [ ] **Step 2: Live-lead check (acceptance #2):** after next poll cycle, confirm any current LAFD Tier 1 incident appears scored with working map link (if none active, verify newest stored one against PulsePoint web history).
- [ ] **Step 3: Staleness drill (acceptance #6):** unschedule cron, wait/override `last_ok_poll` 2 h back via SQL, confirm red banner; reschedule, banner clears.
- [ ] **Step 4: CSV in spreadsheet (acceptance #5):** download a real day, open, confirm trace columns merge and formula cell inert.
- [ ] **Step 5: Trace round-trip (acceptance #3, conditional):** only if the owner has set `TRACERFY_TOKEN` by now — trace one Hot lead (owner confirms the ~$0.20 spend first), verify owner name/phone render; trace it again, verify `cached: true` and no second charge. If no token yet: record "pending token" in README and leave for the owner's first real use.
- [ ] **Step 6: 48-h soak (acceptance #1):** runs unattended post-handoff; owner's daily check + banner is the monitor. Record start time in README.
- [ ] **Step 7: Commit** `chore: acceptance fixes` (if any) and final report.
