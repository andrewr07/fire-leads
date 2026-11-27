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
// Street name is bounded to 1–4 whitespace-separated words so it cannot swallow
// filler before the real house number (e.g. the unit count in
// "Engine 2 respond to ... at 507 Glen Forest Drive" — the "2" must not anchor it).
const ADDRESS_RE = new RegExp(
  String.raw`\b(\d{1,6})\s+((?:[NSEW]\.?|North|South|East|West)\s+)?((?:[A-Za-z][A-Za-z0-9.'-]*\s+){0,3}[A-Za-z][A-Za-z0-9.'-]*)\s+(${STREET_SUFFIX})\b`,
  "i",
);
const UNIT_RE =
  /\b(Engine|Truck|Ladder|Rescue|Medic|Ambulance|Battalion|Squad|Tanker|Tender|Quint|Brush|Chief|Tower|Rehab)\s+(\d+)\b/gi;

const STRUCTURE_NOUN =
  "structure|building|house|residential|commercial|apartment|dwelling|duplex|garage|kitchen|basement|attic|chimney|porch|shed|barn|warehouse|townhouse|condo";
const MEDICAL_RE =
  /\b(sick|medical|ems|mva|chest pain|difficulty breathing|trouble breathing|unconscious|unresponsive|injured|injury|cardiac|arrest|overdose|stroke|seizure|fallen|diabetic|allergic|bleeding|hemorrhage|laceration|childbirth|obstetric|psych|behavioral|welfare check|lift assist|abdominal|syncope|fainting)\b/;

function detectType(s: string): string | null {
  // Strip fire-AGENCY boilerplate so the word "fire" in a department/district
  // name is never read as an actual fire. Dispatch on a fire channel is full of
  // this; without stripping, every medical run on the channel scored as a fire.
  const t = s.replace(
    /\bfire (department|district|protection(\s+district)?|prevention|rescue|marshal|station|company|house|academy|chief|training|dispatch)\b/g,
    " ",
  );
  const confirmed = /\bworking\b|\bfully involved\b|\b(second|third|fourth|greater)\s+alarm\b|\bdefensive\b/.test(t);
  const base = () =>
    /\bcommercial\b|\bwarehouse\b/.test(t)
      ? "CF"
      : /\bresidential\b|\bapartment\b|\bhouse\b|\bdwelling\b|\bduplex\b|\btownhouse\b|\bcondo\b|\bmobile home\b/.test(t)
      ? "RF"
      : "SF";

  // Specific non-structure fires first.
  if (/\b(vehicle|car|auto|truck)\s+fire\b/.test(t)) return "VF";
  if (/\b(brush|grass|vegetation|wildland|field)\s+fire\b/.test(t)) return "VEG";
  if (/\b(trash|rubbish|dumpster|refuse|garbage)\s+fire\b/.test(t)) return "GF";

  // A GENUINE structure fire: a structure noun next to "fire" (either order), a
  // "working fire", or fire with visible smoke/flames. The bare word "fire" alone
  // is NOT enough here (that was the false-positive source) — it falls through to
  // the medical check below and only then to a terse-fire fallback.
  const genuineFire = new RegExp(String.raw`\b(?:${STRUCTURE_NOUN})\b[\w\s,]{0,15}\bfire\b`).test(t) ||
    new RegExp(String.raw`\bfire\b[\w\s,]{0,15}\b(?:${STRUCTURE_NOUN})\b`).test(t) ||
    /\bworking fire\b/.test(t) ||
    /\bfire\b[\w\s,]{0,15}\b(?:showing|involved|flames)\b/.test(t) ||
    /\b(?:smoke|flames) showing\b/.test(t);
  if (genuineFire) return confirmed ? "W" + base() : base();

  // Medical precedes the weak signals and the terse-fire fallback: a fire crew's
  // medical run (stroke, sick person, "medical call") is not a fire lead.
  if (MEDICAL_RE.test(t)) return "ME";

  if (/\bfire alarm\b|\balarm (sounding|activation|company)\b|\bsmoke detector\b/.test(t)) return "FA";
  if (/\bsmoke (investigation|detector|odor|in the)\b|\bodor of smoke\b/.test(t)) return "SI";

  // Terse real fire ("Engine 1, Engine 2, 123 Main Street, fire"): a bare fire
  // token survives only after boilerplate was stripped and medical ruled out.
  if (/\bfire\b/.test(t)) return confirmed ? "W" + base() : base();

  return null;
}

/** Parse a transcribed dispatch transmission. null = not a dispatch we recognize. */
export function extractDispatch(transcript: string): Dispatch | null {
  const s = transcript.toLowerCase();
  const type = detectType(s);
  if (type === null) return null;

  const m = transcript.match(ADDRESS_RE);
  const address = m ? m[0].replace(/\s+/g, " ").trim() : null;

  // De-dupe apparatus: dispatch audio repeats the assignment, so the same rig is
  // mentioned several times. Count DISTINCT units (case-insensitive) with
  // normalized casing, or the unit count — and the severity score — inflate.
  const units: RawUnit[] = [];
  const seen = new Set<string>();
  for (const u of transcript.matchAll(UNIT_RE)) {
    const rig = u[1].charAt(0).toUpperCase() + u[1].slice(1).toLowerCase();
    const id = `${rig} ${u[2]}`;
    const key = id.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    units.push({ id, status: null });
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
