// Pure lead-presentation helpers — no DOM, no network, so they run in the browser
// (imported by app.js) and under `deno test` (leads_test.ts) unchanged.
//
// Code meanings are the project's canonical incident types (fire-leads-v2-design.md):
// SF/RF/CF structure/residential/commercial fire, W* crew-confirmed "working" variants,
// AF appliance, CHIM chimney, ELF electrical, EX explosion, SC structural collapse,
// TCS vehicle-into-structure; Tier 2 = alarms / smoke / waterflow / flooding.

export const FIRE_TYPES = {
  // Tier 1 — leads
  SF:  { label: "Single-family / structure fire", angle: "Likely smoke + water damage — lead with fire & water mitigation." },
  RF:  { label: "Residential structure fire", angle: "Likely smoke + water damage — lead with fire & water mitigation." },
  CF:  { label: "Commercial building fire", angle: "Commercial loss — pitch emergency board-up plus contents & structure restoration." },
  WSF: { label: "Working structure fire (crew-confirmed)", angle: "Confirmed working fire — expect heavy damage; strong restoration lead." },
  WRF: { label: "Working residential fire (crew-confirmed)", angle: "Confirmed working fire — expect heavy damage; strong restoration lead." },
  WCF: { label: "Working commercial fire (crew-confirmed)", angle: "Confirmed commercial fire — board-up plus large-loss restoration." },
  WF:  { label: "Working fire (crew-confirmed)", angle: "Confirmed working fire — expect significant damage." },
  AF:  { label: "Appliance fire", angle: "Localized smoke/water damage — quick mitigation & cleanup pitch." },
  CHIM:{ label: "Chimney fire", angle: "Chimney/attic fire — smoke damage; offer inspection + cleanup." },
  ELF: { label: "Electrical fire", angle: "Electrical fire — smoke damage plus possible rewiring coordination." },
  EX:  { label: "Explosion", angle: "Explosion — major structural damage; rebuild potential." },
  SC:  { label: "Structural collapse", angle: "Structural collapse — major damage; stabilization + rebuild." },
  TCS: { label: "Vehicle into structure", angle: "Vehicle-into-structure — structural repair + board-up." },
  // Tier 2 — context calls (hidden by default)
  FA:  { label: "Fire alarm", angle: "Unconfirmed alarm — may upgrade to a real fire; watch for a re-type." },
  SI:  { label: "Smoke investigation", angle: "Smoke investigation — could become a fire lead if confirmed." },
  SD:  { label: "Smoke detector", angle: "Smoke-detector call — usually minor." },
  WFA: { label: "Waterflow alarm", angle: "Waterflow alarm — possible water-damage lead." },
  FL:  { label: "Flooding", angle: "Flooding — water-damage mitigation opportunity." },
  WE:  { label: "Water emergency", angle: "Water emergency — water-damage mitigation opportunity." },
};

export function plainType(code) {
  return FIRE_TYPES[code]?.label ?? code;
}

// Roll the stored `city` up to a clean market. LA stores neighborhoods and Seattle
// stores "Seattle, WA"; scanner leads store "<County>, ST" which maps to its metro.
const COUNTY_METRO = {
  "Winnebago County, IL": "Rockford",
  "DeKalb County, IL": "DeKalb",
  "Boone County, IL": "Boone",
  "Genesee County, MI": "Flint",
  "Lucas County, OH": "Toledo",
  "Mahoning County, OH": "Youngstown",
};

export function marketFor(row) {
  if (row.agency_id === "LAFD") return "Los Angeles";
  if (row.agency_id === "SEATTLE_FIRE") return "Seattle";
  const c = (row.city ?? "").trim();
  if (COUNTY_METRO[c]) return COUNTY_METRO[c];
  if (/,\s*WA$/.test(c)) return "Seattle";
  return c || "Other";
}

export function severityLabel(score) {
  if (score >= 70) return "Hot";
  if (score >= 40) return "Warm";
  return "Cold";
}

// One-line conversation opener for the caller: the restoration angle for this fire
// type, prefixed with urgency when the lead scores Hot.
export function callCue(row) {
  const base = FIRE_TYPES[row.call_type]?.angle ?? "Fire incident — potential restoration lead.";
  return severityLabel(row.score) === "Hot" ? "Major incident. " + base : base;
}
