// Scanner → lead extraction (market-agnostic core of the scanner+AI ingest).
//
// Turns a fire-dispatch radio transmission (transcribed to text) into the same
// RawIncident shape every other source produces, so it flows through the existing
// classify/score/upsert path into the incidents table.
//
// This is the deterministic baseline: it reliably parses standard dispatch phrasing
// ("<apparatus> respond to a <type>, <address>"). Messy or garbled transcripts are
// where an LLM extractor is layered on top (same output contract) — but the clean
// cases, which are the majority, need no model and are fully testable here.

import type { RawIncident, RawUnit } from "./pulsepoint.ts";

export type Dispatch = { type: string; address: string | null; units: RawUnit[] };

const STREET_SUFFIX =
  "Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Drive|Dr|Lane|Ln|Place|Pl|Court|Ct|Way|Parkway|Pkwy|Highway|Hwy|Terrace|Ter|Circle|Cir|Trail|Trl";
const ADDRESS_RE = new RegExp(
  String.raw`\b(\d{1,6})\s+((?:[NSEW]\.?|North|South|East|West)\s+)?([A-Za-z][A-Za-z0-9 .'-]*?)\s+(${STREET_SUFFIX})\b`,
  "i",
);
const UNIT_RE =
  /\b(Engine|Truck|Ladder|Rescue|Medic|Ambulance|Battalion|Squad|Tanker|Tender|Quint|Brush|Chief|Tower|Rehab)\s+(\d+)\b/gi;

function detectType(s: string): string | null {
  const confirmed = /\bworking\b|\bfully involved\b|\b(second|third|fourth|greater)\s+alarm\b|\bdefensive\b/.test(s);
  const mentionsFire = /\bfire\b|\bsmoke showing\b|\bflames\b/.test(s);

  if (/\b(vehicle|car|auto)\s+fire\b/.test(s)) return "VF";
  if (/\b(brush|grass|vegetation|wildland)\s+fire\b/.test(s)) return "VEG";
  if (/\b(trash|rubbish|dumpster|refuse)\s+fire\b/.test(s)) return "GF";

  if (mentionsFire) {
    const base = /\bcommercial\b/.test(s) ? "CF" : /\bresidential\b|\bapartment\b|\bhouse\b|\bdwelling\b/.test(s) ? "RF" : "SF";
    return confirmed ? "W" + base : base;
  }
  if (/\bfire alarm\b|\balarm (sounding|activation|company)\b|\bfire alarm\b/.test(s)) return "FA";
  if (/\bsmoke (investigation|detector|odor)\b|\bodor\b/.test(s)) return "SI";
  if (/\b(sick|medical|ems|chest pain|difficulty breathing|unconscious|injured|cardiac|overdose|stroke|seizure)\b/.test(s)) {
    return "ME";
  }
  return null;
}

/** Parse a transcribed dispatch transmission. null = not a dispatch we recognize. */
export function extractDispatch(transcript: string): Dispatch | null {
  const s = transcript.toLowerCase();
  const type = detectType(s);
  if (type === null) return null;

  const m = transcript.match(ADDRESS_RE);
  const address = m ? m[0].replace(/\s+/g, " ").trim() : null;

  const units: RawUnit[] = [];
  for (const u of transcript.matchAll(UNIT_RE)) {
    units.push({ id: `${u[1]} ${u[2]}`, status: null });
  }

  return { type, address, units };
}

/** Wrap an extracted dispatch as a RawIncident for the shared scoring/upsert path. */
export function dispatchToIncident(
  d: Dispatch,
  id: string,
  receivedAt: string,
  city: string | null = null,
): RawIncident | null {
  return {
    id,
    type: d.type,
    address: d.address,
    city,
    lat: null,
    lon: null,
    receivedAt,
    closedAt: null,
    units: d.units,
  };
}
