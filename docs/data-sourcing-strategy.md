# Fire-lead data sourcing — every option (and the real constraint)

**Date:** 2026-11-16 · For expanding beyond LA (Rockford/Freeport IL, Madison WI, etc.)

## The one constraint that decides everything: address precision

Skip-trace (Tracerfy) needs an **exact street address** — the specific house.
Sources split hard on this:

- **Exact address** → raw CAD dispatch data (what dispatchers actually broadcast).
  Access-controlled or must be captured.
- **Block-rounded** ("3100 block Forest Run Way") → almost every *public/open* source,
  rounded for privacy. **Not skip-traceable.**

LA worked because LAFD is a rare unicorn: a public RSS feed with **exact** addresses.
Most markets do **not** publish that. So expansion = solving "how do I get exact
addresses legally" per market.

## Every sourcing method

| # | Source | Coverage | Address | Cadence | Legal/access | Cost | Build |
|---|--------|----------|---------|---------|--------------|------|-------|
| 1 | **PulsePoint** (scrape) | nearly all US fire depts | exact | real-time | ❌ TOS forbids extraction + actively bot-blocked | — | — (off-limits) |
| 2 | **PulsePoint** (sanctioned partner) | same | exact | real-time | ✅ if granted | ? | low |
| 3 | **Citizen Enterprise API** | major metros only (no public list; Rockford/Madison unconfirmed, likely no) | exact-ish | real-time | ✅ licensed | $$ (demo/quote) | low |
| 4 | Other commercial (Dataminr, samdesk, RapidSOS/RapidDeploy) | enterprise/metro | varies | real-time | ✅ licensed | $$$ | low |
| 5 | **Active911 / IamResponding** | per-agency | exact | real-time | only if you ARE the agency/partner | $ | low |
| 6 | **Direct county-911 / dispatch CAD feed** | that county | exact | real-time | ✅ via contract/MOU/relationship | low/free | med |
| 7 | **Municipal/county open data** | varies | usually block | hourly–daily, lagged | ✅ open | free | low |
| 8 | **Fire dept "daily reports" / incident pages** | that dept | often block | daily, curated | ✅ public | free | low |
| 9 | **FOIA / NFIRS incident reports** | any dept | exact | lagged days–weeks | ✅ public records | free/small | med |
| 10 | **Scanner audio + AI transcription** | anywhere with a feed | **exact** (dispatcher reads it) | real-time | ✅ public airwaves | low (compute) | **high** |
| 11 | State fire marshal / NFIRS aggregate | statewide | exact | months lag | ✅ | free | low |

## What this means per market

**Rockford + Roscoe, Rockton, Loves Park, Machesney Park, Cherry Valley (Winnebago Co.)**
- No clean exact feed. The county open-data log (`i96m-iu3n`) is the **Sheriff's police
  CFS** — traffic/accidents/alarms, only a generic "Service Other Agency Fire," no
  structure-fire detail. Not usable for leads.
- Real fire dispatch lives in the districts (Harlem-Roscoe FPD, North Park, Northwest
  FPD, Rockford FD) → PulsePoint/Active911. Broadcastify carries Harlem-Roscoe Fire Tac1.
- **Routes:** direct Winnebago County 911 / district feed (exact, needs relationship) ·
  scanner+AI (exact, build-heavy) · sanctioned PulsePoint/Citizen (if covered/affordable).

**Freeport (Stephenson Co.)** — different county; its own 911/FD outreach, same routes.

**Madison WI (Dane Co.)**
- Better open-data culture, but the official MFD **Daily Reports** feed
  (`cityofmadison.com/feed/dailyreport`, RSS) is **block-level + curated + no time** →
  not directly skip-traceable, not every fire. Dane County CAD has no public real-time API.
- **Routes:** direct Dane County 911 feed (most winnable given the open culture) ·
  scanner+AI · the RSS as a *signal* layer cross-checked against exact sources.

## Recommended combinations (not one source — a stack)

1. **Exact-address real-time layer (pick one):**
   - Direct county-911 / fire-district CAD feed (cleanest, free, needs a relationship) — **preferred where obtainable**, or
   - Scanner + AI transcription (independent, works anywhere with a feed, high build), or
   - Licensed feed (Citizen) where covered.
2. **Verification/backfill layer:** FOIA / NFIRS incident reports — confirm the exact
   address and fill gaps; not real-time.
3. **Signal/dedup layer:** official open data + fire daily-report RSS — cheap corroboration
   and "did we miss one" checks, even when block-rounded.
4. **Enrichment:** county parcel/GIS to resolve a block-level hit toward the structure
   (imperfect), then Tracerfy on the exact address.

**Bottom line:** outside LA-style unicorns, exact addresses come from (a) a government
relationship, (b) a paid license, or (c) scanner+AI you build. A combination — scanner+AI
for real-time exact, FOIA for verification, open-data RSS for dedup — is the pragmatic path,
and a county-911 relationship is the long-game upgrade.
