// Seattle Fire Department "Real-Time Fire 911 Calls" adapter.
//
// Source: data.seattle.gov Socrata dataset kzjm-xkqj (SODA JSON API), updated
// ~every 5 min, license-clean, no key, meant for automated polling. Drops into the
// same seam as lafd_rss.ts — emits RawIncident[] with SFD CAD incident types
// translated to the capture codes scoring expects.
//
// Record shape (per SODA row): { address, type, datetime, latitude, longitude,
// report_location, incident_number }. datetime is Pacific LOCAL time with no
// offset (e.g. "2026-12-18T14:40:00.000"); Seattle is America/Los_Angeles, same as
// LA, so the leads_day view's PT bucketing is already correct.
//
// NOTE: this feed carries NO apparatus list and NO close time, so unit_count is 0
// and duration is null — severity scoring falls back to the type base only (Seattle
// fires land ~Cold/Warm). That is a feed limitation, not a bug; base weights are in
// the config table if these should rank higher.

import type { RawIncident } from "./pulsepoint.ts";

// SFD CAD type string -> capture code. Only GENUINE structure fires are captured
// (alarms, car/brush/rubbish/dumpster, medical/aid/rescue are deliberately left
// unmapped so scoring.classify() drops them). "Fire in Building" etc. are actual
// reported fires on this feed; automatic-alarm activations are separate types.
export const SEATTLE_FIRE_TYPES: Record<string, string> = {
  "Fire in Building": "SF",
  "Fire in Single Family Res": "RF",
  "Fire In A Highrise": "CF",
  "Fire in a Highrise": "CF",
  "Chimney Fire": "CHIM",
  "Garage Fire": "SF",
};

/** The exact type strings we pull — used both for the server-side filter and mapping. */
export const SEATTLE_CAPTURE_TYPES = Object.keys(SEATTLE_FIRE_TYPES);

/** SFD type text -> capture code, or the original text (which scoring drops). */
export function mapSeattleType(type: string): string {
  return SEATTLE_FIRE_TYPES[type.trim()] ?? type;
}

function laUtcOffsetHours(d: Date): number {
  const name = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    timeZoneName: "shortOffset",
  }).formatToParts(d).find((p) => p.type === "timeZoneName")?.value ?? "GMT-8";
  return Number(name.match(/GMT([+-]\d{1,2})/)?.[1] ?? -8);
}

/** "2026-12-18T14:40:00.000" (Pacific local, no offset) -> real UTC ISO string. */
export function seattleLocalToIso(local: string): string {
  const m = local.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/);
  if (!m) return "";
  const [, y, mo, d, hh, mm, ss] = m;
  // Offset depends on the date (PST vs PDT); probe at noon of that day.
  const probe = new Date(`${y}-${mo}-${d}T12:00:00Z`);
  const off = laUtcOffsetHours(probe);
  const sign = off >= 0 ? "+" : "-";
  const p2 = (n: number) => String(n).padStart(2, "0");
  return new Date(`${y}-${mo}-${d}T${hh}:${mm}:${ss}${sign}${p2(Math.abs(off))}:00`).toISOString();
}

export type SeattleRecord = {
  address?: string;
  type?: string;
  datetime?: string;
  latitude?: string;
  longitude?: string;
  incident_number?: string;
};

export function parseSeattleIncidents(rows: SeattleRecord[]): RawIncident[] {
  const out: RawIncident[] = [];
  for (const r of rows) {
    const id = (r.incident_number ?? "").trim();
    if (!id) continue;
    const addr = (r.address ?? "").trim();
    const lat = r.latitude ? Number(r.latitude) : null;
    const lon = r.longitude ? Number(r.longitude) : null;
    out.push({
      id,
      type: mapSeattleType(r.type ?? ""),
      address: addr.length ? addr : null,
      city: "Seattle, WA", // enables correct trace state (WA) + distinguishes market
      lat: Number.isFinite(lat as number) ? lat : null,
      lon: Number.isFinite(lon as number) ? lon : null,
      receivedAt: r.datetime ? seattleLocalToIso(r.datetime) : "",
      closedAt: null,
      units: [], // feed carries no apparatus list
    });
  }
  return out;
}

const BASE = "https://data.seattle.gov/resource/kzjm-xkqj.json";

/** Pacific-local naive timestamp "YYYY-MM-DDTHH:MM:SS" for a cutoff `hoursAgo` back. */
function seattleCutoff(now: Date, hoursAgo: number): string {
  const past = new Date(now.getTime() - hoursAgo * 3600_000);
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: "America/Los_Angeles",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
  }).format(past).replace(" ", "T");
}

/**
 * Fetch recent SFD fire incidents. Server-side $where filters to the captured fire
 * types and the recent window, so we pull only real fires (not the medical/aid
 * firehose). Idempotent: the upsert dedups on incident_number across runs.
 */
export async function fetchSeattleIncidents(
  opts: { fetchImpl?: typeof fetch; now?: () => Date; windowHours?: number } = {},
): Promise<RawIncident[]> {
  const doFetch = opts.fetchImpl ?? fetch;
  const now = opts.now ? opts.now() : new Date();
  const cutoff = seattleCutoff(now, opts.windowHours ?? 24);
  const typeList = SEATTLE_CAPTURE_TYPES.map((t) => `'${t.replace(/'/g, "''")}'`).join(",");
  const where = `type in(${typeList}) AND datetime > '${cutoff}'`;
  const url = `${BASE}?$where=${encodeURIComponent(where)}&$order=${encodeURIComponent("datetime DESC")}&$limit=500`;
  const res = await doFetch(url, { headers: { "Accept": "application/json" } });
  if (!res.ok) throw new Error(`seattle soda: HTTP ${res.status}`);
  return parseSeattleIncidents(await res.json() as SeattleRecord[]);
}
