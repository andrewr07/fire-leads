// Pure classification + severity scoring. No I/O. The SQL view does the real
// day-bucketing; laDay() exists to pin that semantics in tests.

import type { Config } from "./config.ts";
import type { RawIncident } from "./pulsepoint.ts";

export type ScoredIncident = RawIncident & {
  tier: 1 | 2;
  score: number;
  durationMin: number | null;
  unitCount: number;
  traceable: boolean;
};

/** Tier 1 (lead), tier 2 (context), or null (drop). */
export function classify(type: string, cfg: Config): 1 | 2 | null {
  if (cfg.captureTier1.includes(type)) return 1;
  if (cfg.captureTier2.includes(type)) return 2;
  return null;
}

export function durationMin(i: RawIncident): number | null {
  if (!i.closedAt) return null;
  const r = Date.parse(i.receivedAt);
  const c = Date.parse(i.closedAt);
  if (Number.isNaN(r) || Number.isNaN(c)) return null;
  return Math.max(0, Math.round((c - r) / 60000));
}

export function scoreIncident(i: RawIncident, tier: 1 | 2, cfg: Config): number {
  const w = cfg.scoreWeights;
  let base: number;
  if (tier === 2) base = w.base.tier2;
  else if (w.confirmedCodes.includes(i.type)) base = w.base.confirmed;
  else if (w.plainFireCodes.includes(i.type)) base = w.base.plainFire;
  else base = w.base.otherTier1;

  const unitCount = i.units.length;
  const unitPts = Math.min(unitCount * w.perUnit, w.unitCap);

  const dur = durationMin(i);
  const durPts = dur === null
    ? 0
    : Math.min(Math.floor(dur / w.durationBucketMin) * w.perDurationBucket, w.durationCap);

  let score = base + unitPts + durPts;
  if (dur !== null && dur < w.quickClearMaxMin && unitCount <= w.quickClearMaxUnits) {
    score = score / 2;
  }
  return Math.max(0, Math.min(100, Math.round(score)));
}

export function severityLabel(score: number, cfg: Config): "Hot" | "Warm" | "Cold" {
  if (score >= cfg.thresholds.hot) return "Hot";
  if (score >= cfg.thresholds.warm) return "Warm";
  return "Cold";
}

/**
 * Traceable = has a leading house number and is not a freeway / campus-placeholder
 * / directional-only address. (Skip-trace needs a real mailing address.)
 */
export function isTraceable(address: string | null): boolean {
  if (!address) return false;
  const a = address.trim();
  if (!/^\d/.test(a)) return false;
  if (/\bFWY\b|\bXX\b/.test(a)) return false;
  const street = a.replace(/^\d+\s*/, "");
  if (/^(NB|SB|EB|WB)\b/.test(street)) return false;
  return true;
}

/** YYYY-MM-DD in America/Los_Angeles (test-only pin of the SQL view's bucketing). */
export function laDay(iso: string): string {
  const d = new Date(iso);
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

/** Classify + score + enrich, or null to drop. */
export function toScored(i: RawIncident, cfg: Config): ScoredIncident | null {
  const tier = classify(i.type, cfg);
  if (tier === null) return null;
  return {
    ...i,
    tier,
    score: scoreIncident(i, tier, cfg),
    durationMin: durationMin(i),
    unitCount: i.units.length,
    traceable: isTraceable(i.address),
  };
}
