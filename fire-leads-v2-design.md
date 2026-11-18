# Fire Leads v2 — Design Document

**Date:** 2026-11-15
**Status:** Draft for approval
**Replaces:** Loss Intake Console (gabe-lead.vercel.app + Supabase `loss-intake-console`)

## Intent and the Why

The current system scans for *disaster-scale* events (NIFC wildfire perimeters, NWS flood alerts). That rarely produces leads, because most fire damage in a city is a **single house or apartment fire**, not a mass event. The new system watches **real-time fire dispatch data** for Los Angeles: every time LAFD or LA County Fire is dispatched to a structure fire, the incident — with its exact street address — becomes a candidate lead. The owner then wants: open a console **once a day**, see yesterday's/recent confirmed structure fires ranked by severity, skip-trace the good ones for the owner's name and phone, and export a CSV.

Who it's for: the owner's water/fire restoration lead business (single operator for now; "Gabe" is the end customer of the leads).

## Validated Facts (recon, 2026-11-15)

- All 4 LAFD bureaus (Central, South, Valley, West) and all 9 LA County FD divisions publish live CAD incidents to PulsePoint. Confirmed by watching the live feed.
- Addresses are **exact street addresses** (e.g., "4905 S WILTON PL"), not block-rounded. Freeway incidents use freeway mile-style addresses. Some campus addresses are placeholders ("57 UCLA XX").
- Incident types are standardized and distinguish exactly what we need: `SF` Structure Fire, `RF` Residential Fire, `CF` Commercial Fire, `WSF/WRF/WCF` *Confirmed* (crew-verified) variants, vs. `VF` Vehicle Fire, `VEG` Vegetation Fire, `GF` Refuse/Garbage Fire, `FA` Fire Alarm, etc.
- Each incident lists **units assigned** and (once closed) **duration on scene**. Observed: a real house fire ran 16 units / 1h25m; trash fires run 1 engine / ~15 min. This is our free severity signal.
- Volume observed in one ~9.5-hour window, LAFD citywide: 2 structure fires, ~15 refuse fires, ~3 vehicle fires, many alarms. Expect roughly **2–6 structure-fire leads/day** for LA city; county divisions add more.
- Latency from dispatch to feed: ~1 minute. (We don't need it, but collection does need to run continuously — the feed only retains the last ~100 incidents per agency, under a day of LAFD volume.)
- Data access is via PulsePoint's **unofficial** web API (`api.pulsepoint.org` / `web.pulsepoint.org`, encrypted JSON payload; the open-source `pulsepoint` npm package v1.5.x decodes it). There is no official public API. Fallbacks exist (Citizen Enterprise API — commercial; scanner audio + AI — large build).
- **Recon honesty note:** the facts above were confirmed *visually* through PulsePoint's web app, not programmatically. The incident type codes (SF, RF, CF, WSF, WRF, WCF, AF, CHIM, ELF, EX, SC, TCS, FA, SI, SD, WFA, FL, WE, VF, VEG, GF, …) ARE confirmed — they were read directly from PulsePoint's own incident-type selector, exact values included. What has NOT yet been proven: a working programmatic fetch + decode, and the 13 agency IDs as the API spells them. That is Phase 0 below.

## Goals

1. Capture every LAFD + LA County FD fire-relevant dispatch continuously, 24/7, with no missed days.
2. Present a **daily lead console**: confirmed/likely structure fires, ranked, with address, map link, units, duration, times.
3. One-click skip-trace per lead (owner name, phones, mailing address, property data) via the existing Tracerfy integration, cached so a lookup is never paid for twice.
4. CSV export of any day's leads with trace data merged.
5. Login-protected: nobody but the owner can view leads or spend Tracerfy credits.
6. Cost ≈ $0/month infrastructure; Tracerfy spend only when tracing.

## Non-Goals

- Real-time/push alerting (explicitly declined — daily cadence).
- Other cities at launch (architecture must make adding agencies a config change, nothing more).
- Flood/water-damage leads from dispatch data at launch (LAFD medical/flooding calls are sparse in the feed; revisit later).
- Selling access to third parties / multi-tenant accounts.
- CRM features (status tracking, notes, assignment). CSV is the handoff.

## Anti-Goals (failure even if it "works")

- A pipeline that silently stops collecting (a quiet week-long gap of missed fires is worse than a loud crash).
- Burning Tracerfy credits on junk (trash fires, false alarms, freeway car fires) or letting strangers spend them (the old app allowed both).
- Leads so stale the fire was weeks ago.

## Constraints

- Stack: Supabase (Postgres + Edge Functions + cron) and a static Vercel frontend — same stack as v1, owner is familiar with it, free tier.
- The existing Supabase project `loss-intake-console` is paused; it holds the working `trace` edge function and the `owners` cache table.
- Supabase free tier pauses projects after ~1 week of inactivity; continuous polling itself prevents this.
- PulsePoint API is unofficial: it can change shape, keys, or access policy without notice.

## Approaches Considered

- **A. PulsePoint poller + daily console (CHOSEN).** Scheduled Supabase job polls 13 agency feeds, filters to fire types, stores incidents, console ranks daily leads, Tracerfy on demand. Near-zero cost; reuses working v1 pieces; unofficial-API risk mitigated by isolating the fetch/decode in one module and monitoring for silence.
- **B. Citizen Enterprise API.** Official commercial real-time feed. Rejected for now: enterprise sales/pricing for sub-minute latency we don't need. Documented as the paid fallback if PulsePoint access ever dies.
- **C. Scanner audio + AI transcription.** Maximum independence, but a far larger build (audio pipeline, address transcription errors, per-city radio config). Rejected for a daily-cadence tool.

The owner chose A after seeing all three.

## System Design

### Phase 0 — De-risk spike (before any other build work)

Prove the riskiest component first, as throwaway code: fetch and decode live incidents for one LAFD agency programmatically (port or wrap the `pulsepoint` npm package's decode), discover and record all 13 agency IDs as the API spells them, and capture 2–3 real decoded payloads as fixture files. The contract test in "Reliability" is written against those fixtures. If this spike fails outright, stop and revisit approaches (Citizen API) before any further build. Expected: hours, not days.

### Components

1. **`poll` edge function (new).** Runs every 15 minutes via Supabase cron. For each configured agency (13 at launch): fetch active + recent incidents from PulsePoint, decode, keep incidents whose type is in the **capture list**, upsert into `incidents` by PulsePoint incident ID. Updates `units`, `closed_at`/duration, and call type on every poll (CAD re-types calls, e.g., Smoke Investigation → Structure Fire; keep a `type_history` array). Writes a heartbeat row per run with per-agency success/failure counts.
2. **`trace` edge function (reused from v1, unchanged logic).** Tracerfy lookup with `owners` cache, token server-side. Now requires an authenticated user (see Security).
3. **Daily lead view (SQL view or query).** Incidents from the capture list, scored (below), grouped by calendar day (America/Los_Angeles), joined to any cached trace data.
4. **Console frontend (new, static, on the existing Vercel project).** Login screen → day-by-day lead list (default: yesterday + today) → trace buttons → CSV export. Same 3-file vanilla JS style as v1 unless the builder prefers otherwise; no framework requirement.

### Capture list and scoring

Two tiers; both are **stored**, only Tier 1 is shown by default:

- **Tier 1 — leads:** Structure Fire (SF), Residential Fire (RF), Commercial Fire (CF), Confirmed variants (WSF/WRF/WCF/WF), Appliance Fire (AF), Chimney Fire (CHIM), Electrical Fire (ELF), Explosion (EX), Structural Collapse (SC), Collision Involving Structure (TCS).
- **Tier 2 — context (hidden by default, toggleable):** Fire Alarm (FA), Smoke Investigation (SI), Smoke Detector (SD), Waterflow Alarm (WFA), Flooding (FL), Water Emergency (WE). Stored because a Tier 2 call sometimes *is* the fire (re-typed later), and waterflow/flooding may become water-damage leads later.
- **Never captured:** medical, vehicle fires (VF/VFT/EVF), vegetation (VEG/WVEG), refuse (GF), traffic collisions (except TCS), lockouts, etc.

**Severity score (0–100), computed, shown as Hot/Warm/Cold:**

- Type base: Confirmed structure/residential/commercial fire = 50; plain SF/RF/CF = 35; AF/CHIM/ELF/TCS/EX/SC = 20; Tier 2 = 5.
- - Units: +3 per responding unit, capped at +30 (16-unit house fire maxes this).
- Duration: +1 per 6 minutes on scene, capped at +20.
- Penalty: closed in under 15 minutes with ≤2 units → score halved (likely nothing-burger).
- Thresholds: Hot ≥ 70, Warm 40–69, Cold < 40. Builder may tune after seeing a week of real data; thresholds live in one config table/constant.

### Data model (new project tables)

- `agencies` — id (PulsePoint agency ID), name, timezone, enabled. Seeded with the 13 LA agencies.
- `incidents` — pulsepoint_id (unique), agency_id, call_type (current), type_history jsonb, address, city, lat, lon, units jsonb, unit_count, received_at, closed_at, duration_min, score, tier, first_seen_at, last_seen_at, raw jsonb.
- `poll_runs` — run_at, agency_id, ok boolean, incident_count, error text. (Heartbeat + debugging.)
- `owners` — carried over from v1 as-is (address_key unique, trace payload, traced_at).
- `leads_day` view — Tier 1 incidents with score, day bucket in LA time, joined owner summary.

### Security (fixes v1's holes)

- Supabase **email+password auth, single user: the owner only** (owner's decision 2026-11-15 — no account for Gabe at launch; Gabe receives CSVs. Adding a second account later is a config change, not a build change). RLS: all tables deny anon entirely; authenticated role gets SELECT on incidents/views and nothing else direct. Public sign-ups disabled.
- `trace` and `poll` edge functions: `verify_jwt` on; `trace` additionally checks the caller is in an allowlist of user IDs before spending credits. `poll` is invoked by cron with the service role, not by browsers.
- No Tracerfy token, no service-role key, nothing privileged in the frontend. Anon key alone can read **nothing**.
- CSV export escapes `=`, `+`, `-`, `@` cell prefixes (v1 had formula injection).

### Reliability (anti-goal #1)

- Poller never dies silently: console header shows "last successful poll: X min ago" from `poll_runs`; stale > 2 hours renders a red banner. This is the dead-man's switch the daily user will actually see.
- Each agency polled independently; one agency failing doesn't abort the run.
- PulsePoint fetch/decode isolated in one module with a contract test (fixture of a known decoded payload) so a format change is a one-file fix.
- 15-min cadence × per-agency recent list (~100) means an agency would need >100 incidents in 15 min to drop one — far above LAFD volume.

## Decisions Already Made (by owner)

- Daily cadence, no instant alerts.
- Approach A (PulsePoint) over Citizen API / scanner audio.
- LA first (LAFD + LA County FD), architecture ready for more agencies.

## Decisions Made by Claude (owner may veto)

- **Fresh Supabase project** (e.g., `fire-leads`), not a revival of `loss-intake-console`: clean schema, no NIFC/NWS leftovers. The `trace` function source is already in hand; the `owners` table rows are copied over by briefly restoring the old project (paused ~mid-Oct 2026; Supabase free-tier restores are possible within ~90 days, so this works today but should not wait months). If restore fails, the build proceeds anyway — the cache loss only means a few previously-paid traces could be re-billed on re-trace. Free tier allows 2 active projects, so restoring one + creating one fits.
- **Tracerfy token must be re-entered by the owner** (stored secrets can't be read back out of the old project; owner is checking whether the account/token is still available). The trace feature is built regardless and activates the moment the secret is set; the console shows "trace unavailable — token not configured" until then. If the Tracerfy account is gone, trace is swapped for a new provider behind the same function interface.
- Keep the old NIFC/NWS wildfire-perimeter scan **out** of v2 (it can return later as a separate tab; it solves a different, mass-event problem).
- Reuse the `gabe-lead` Vercel project/domain for the new console (same URL the users already know). v1 frontend is replaced.
- Frontend stays no-framework static (3–5 files), matching v1 and the maintenance reality of a solo project.
- Score thresholds and capture list live in config, not code, so tuning doesn't need a deploy.

## Risk Register / Potential Issues and Bugs

**R1 — Unofficial API breaks (likelihood: medium, impact: high).** PulsePoint can change encryption, endpoints, or block polling. *Mitigations:* isolated fetch/decode module; contract test; stale-poll banner so breakage is noticed same-day; documented fallback path (Citizen API; or the `pulsepoint` npm package community usually updates within days). Poll politely: 15-min interval, sequential agency fetches, no bursts.

**R2 — Terms-of-service / data-use gray zone (medium / medium).** PulsePoint's data is public-safety information shown publicly, but republishing/commercial use isn't an officially granted right. *Mitigations:* data stays private to the owner (login-gated), no public rebroadcast; low-volume polling. Flagged honestly: this is a business-risk acceptance, not a technical fix. (Not legal advice.)

**R3 — Solicitation-law exposure (low-medium / high for the lead *user*).** Cold-contacting fire victims is regulated: DNC/TCPA for calls, and some jurisdictions restrict soliciting disaster victims for a period. *Mitigations:* surface Tracerfy's DNC and litigator flags prominently in the console and CSV (v1 already had the data; v2 makes them unmissable); a one-line disclaimer in the console. The user of the leads owns compliance. (Not legal advice.)

**R4 — False leads from re-typed or false-alarm calls (high / low).** Many "Fire Alarm"/"Smoke Investigation" calls are nothing; some become real fires. *Mitigations:* tier system + score penalty for quick-clear/low-unit incidents; `type_history` keeps upgrades visible; Tier 2 hidden by default.

**R5 — Address edge cases break skip-trace (medium / medium).** Freeway addresses ("1490 SB 405 FWY"), campus placeholders ("57 UCLA XX"), missing apartment unit numbers, intersections. *Mitigations:* address sanity check before enabling the Trace button (must have house number + non-freeway street); freeway/placeholder incidents shown but marked "untraceable"; multi-family fires trace the building owner (often the better lead anyway — absentee landlord).

**R6 — Missed incidents during poller downtime (low / high).** Supabase cron failure, function error, or project pause → silent gap. *Mitigations:* heartbeat table + visible staleness banner (the daily check *is* the monitor); polling activity itself prevents free-tier auto-pause; poll failures logged per-agency.

**R7 — Duplicate or shifting incident records (medium / low).** Same incident in active then recent; details (units, type, closed time) change across polls. *Mitigations:* upsert on PulsePoint incident ID; last-write-wins per field except `type_history` (append) and `first_seen_at` (immutable).

**R8 — Timezone bugs (medium / low).** "Yesterday" must mean LA calendar days; PulsePoint timestamps are ISO/UTC. *Mitigation:* all day-bucketing in SQL with `America/Los_Angeles`; store raw UTC.

**R9 — Trace spend abuse or accidents (low / medium).** *Mitigations:* auth + allowlist containing only the owner (R-fix from v1); global per-day trace cap (default 50, config) enforced in the `trace` function; cost confirmation in UI for batch traces (kept from v1).

**R12 — Tracerfy token unavailable at launch (open / low).** Owner is confirming account access. *Mitigation:* trace ships feature-complete but dormant behind the missing secret; everything else (collection, scoring, console, CSV) works without it, so the pipeline starts accumulating leads on day one either way.

**R10 — Supabase free-tier limits (low / low).** Edge function invocations: 13 agencies × 96 runs/day ≈ 1.2k fetches inside ~96 invocations/day — well under limits; DB size grows ~a few hundred rows/day — trivial. *Mitigation:* none needed; noted so nobody "optimizes" prematurely.

**R11 — Old v1 bugs not to repeat (known / known).** Anon-key credit burn (fixed by auth/allowlist); CSV formula injection (fixed by escaping); `Math.min(...spread)` stack overflow on huge arrays (no giant geometry in v2, but the pattern is banned anyway); unverified RLS (v2 ships with an RLS test: anon client must get zero rows from every table).

## What's Left to the Builder

- Exact PulsePoint decode implementation (use/port the `pulsepoint` npm package vs. minimal in-house decoder) — whichever is cleaner in a Deno edge function.
- Schema details, index choices, view definitions.
- Console layout/visual design (keep v1's clean panel aesthetic; no framework mandate).
- Score formula tuning after a week of live data.
- Whether `poll` fans out 13 agencies in one invocation or batches of N (stay under edge-function timeout; sequential with ~1s spacing is fine at this volume).

## Acceptance (what "done" looks like)

1. Poller has run unattended for 48+ hours with zero missed cycles (verified in `poll_runs`).
2. A real LAFD structure fire from the live feed appears in the console within one poll cycle, correctly scored, with a working map link.
3. Trace on a Hot lead returns owner name/phone, cached on second click (no double spend).
4. Anon (logged-out) requests: every table and both functions return auth errors; nothing readable, nothing spendable.
5. CSV of a day opens in Excel with trace columns merged and no formula execution.
6. Stale-poll banner appears when the poller is manually disabled for 2+ hours.
