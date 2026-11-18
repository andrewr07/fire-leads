# Target market shortlist — where to expand after Rockford

Built from the Nov 2026 market report + the Rockford recon. Rockford taught us the
two things that actually decide a market: **fire volume** (Rockford is small) and
**capturable dispatch** (Rockford *city* is encrypting; the suburbs aren't). The
report adds: avoid where the vendors already cluster (TX, FL, CA, AZ + Chicago metro).

## The scorecard (what makes a market good)

| Factor | Target |
|---|---|
| County population | ~150k–500k (volume without big-vendor attention) |
| Fire rate | **High** — older/Rust Belt housing + vacancy = more structure fires per capita |
| Region | Great Lakes / Rust Belt / Ohio Valley / Mid-South / Southeast (vendors ignore these) |
| Competition | No dispatch-lead vendor page or exclusive (report's "avoid" list is TX/FL/CA/AZ + Chicago) |
| Capturable | Suburban/rural FDs unencrypted **+** a Broadcastify Calls "Fire Dispatch" node or open CAD |
| Clusterable | A core county + 2–4 surrounding rural counties sold as one regional exclusive |

**Encryption caution:** Illinois is trending encrypted (NW Chicago suburbs, Galesburg,
Rockford city, STARCOM21). Ohio / Michigan / Indiana / Wisconsin / Southeast are
generally safer on the dispatch-capture question — but it's a per-county check.

## Shortlist

### Tier 1 — high-fire Rust Belt mid-size (best volume + overlooked)
- **Flint / Genesee Co., MI** (~405k) — among the highest structure-fire rates in the US (vacancy); nobody's selling it.
- **Youngstown / Mahoning + Warren / Trumbull, OH** (~228k + ~200k) — Rust Belt vacancy fires, natural 2-county cluster.
- **Toledo / Lucas Co., OH** (~428k) — high volume, no vendor page.
- **Dayton / Montgomery Co., OH** (~530k) — high fire; top of the size range.
- **Saginaw, MI** (~190k) — very high fire rate for its size; cluster with Flint.
- **Gary / Lake Co., IN (NW Indiana)** (~485k) — high vacancy fires; check Chicago-vendor spillover.

### Tier 2 — mid-size Midwest, overlooked, moderate volume
- **South Bend / St. Joseph Co., IN** (~272k) · **Fort Wayne / Allen Co., IN** (~385k)
- **Kalamazoo** (~261k) · **Lansing / Ingham Co., MI** (~284k)
- **Green Bay / Brown Co.** (~270k) · **Appleton–Oshkosh / Fox Cities, WI**
- **Quad Cities** (Scott Co. IA + Rock Island Co. IL) — cross-border cluster
- **Peoria, IL** (~179k) — good profile but watch STARCOM21 encryption

### Tier 3 — Southeast / Mid-South (higher fire, thin competition)
- **Birmingham / Jefferson Co., AL** (~670k) — big + high fire; target sub-areas
- **Montgomery, AL** (~228k) · **Jackson / Hinds Co., MS** (~220k) — high fire rates
- **Chattanooga / Hamilton, TN** (~366k) · **Knoxville / Knox, TN** (~478k)
- **Columbia / Richland, SC** (~415k) · **Huntington/Charleston, WV** (high fire, almost no competition)

## Per-market verification (the repeatable check, same as Rockford)
For any candidate, confirm before committing:
1. **Competition** — search each vendor's coverage pages for the county (none = open).
2. **Encryption** — RadioReference: is *fire dispatch* (not just tactical) in the clear?
3. **Feed** — Broadcastify Calls "Fire Dispatch" node present, and/or a city open-CAD feed?
4. **Volume** — NERIS Public / DigitalFirehouse fire counts for the core + cluster counties.
5. **Clusterability** — adjacent rural counties to bundle into one exclusive.

## Read
The strongest fits are **Rust Belt Ohio/Michigan** (Flint, Youngstown–Warren, Toledo):
high fire volume from vacancy, overlooked by the TX/FL vendors, and (unlike Rockford city)
not obviously encrypting. They fix Rockford's volume problem while keeping its "uncrowded"
advantage. Rockford still works as a home test market; these are the ones that can carry weight.

## Verified — Flint, Toledo, Youngstown (Nov 17, 2026)

All three pass the capture check, and **all use the same scanner+AI path we built for
Rockford** — none publishes an open-data fire feed, but each has a Broadcastify Calls
**Fire Dispatch** node. So each new market is a *config row* (agency + Calls group id +
default city), reusing the same `scan` function and keys. **One build, N markets.**

| Market | County (pop) | Competition | Fire dispatch encrypted? | Broadcastify Calls | Open data | Volume | Implementation |
|---|---|---|---|---|---|---|---|
| **Flint, MI** | Genesee (~405k) | none | No (police only; fire/EMS left clear) | **Fire Dispatch** + EMS Dispatch + Fire-Tac + Interop + Hospital | none | **High** (vacancy — among US's highest fire rates) | drop-in `scan`; cluster Saginaw/Lapeer/Shiawassee/Tuscola (all on Calls) |
| **Toledo, OH** | Lucas (~428k) | none | No reported (fire on NWORPSS regional trunked P25, clear) | **Fire Dispatch** + Fire/EMS-Tac + Fire-Talk | none (Ohio Public Records / FOIA available) | solid | drop-in `scan`; regional system → Lucas+Fulton+Wood cluster |
| **Youngstown, OH** | Mahoning (~228k) | none | No reported (migrating to Ohio MARCS P25 2025–26) | **Fire Dispatch** + Fire-Tac + Hospital | none | moderate–high (Rust Belt) | drop-in `scan`; best as Youngstown–Warren (Trumbull) cluster; watch MARCS migration |

**Ranking:** Flint > Toledo > Youngstown. Flint has the volume edge (highest fire rate) and
the richest Calls coverage; Toledo is a clean regional-trunked cluster; Youngstown is solid
but smaller and mid-migration to MARCS (a channel/node watch item).

**Key implication:** the `scan` pipeline is market-agnostic — once the Broadcastify Calls
license + OpenAI key are live, adding Flint/Toledo/Youngstown is config, not code. Same for
the Tier 2/3 bench (Kalamazoo, Lansing/Ingham, Jackson, Saginaw, Fort Wayne/Allen are all on
Calls too).
