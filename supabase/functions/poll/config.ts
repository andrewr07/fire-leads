// Canonical runtime config shape. The Supabase `config` table seeds mirror this
// EXACTLY (see migration 0001). Changing weights/thresholds/capture lists is a
// data edit in that table, never a code change (design doc: config, not code).

export type ScoreWeights = {
  base: { confirmed: number; plainFire: number; otherTier1: number; tier2: number };
  confirmedCodes: string[];
  plainFireCodes: string[];
  perUnit: number;
  unitCap: number;
  perDurationBucket: number;
  durationBucketMin: number;
  durationCap: number;
  quickClearMaxMin: number;
  quickClearMaxUnits: number;
};

export type Config = {
  captureTier1: string[];
  captureTier2: string[];
  scoreWeights: ScoreWeights;
  thresholds: { hot: number; warm: number };
  traceDailyCap: number;
  traceAllowedUserIds: string[];
};

export const DEFAULT_CONFIG: Config = {
  captureTier1: ["SF", "RF", "CF", "WSF", "WRF", "WCF", "WF", "AF", "CHIM", "ELF", "EX", "SC", "TCS"],
  captureTier2: ["FA", "SI", "SD", "WFA", "FL", "WE"],
  scoreWeights: {
    base: { confirmed: 50, plainFire: 40, otherTier1: 20, tier2: 5 },
    confirmedCodes: ["WSF", "WRF", "WCF", "WF"],
    plainFireCodes: ["SF", "RF", "CF"],
    perUnit: 3,
    unitCap: 30,
    perDurationBucket: 1,
    durationBucketMin: 6,
    durationCap: 20,
    quickClearMaxMin: 15,
    quickClearMaxUnits: 2,
  },
  thresholds: { hot: 70, warm: 40 },
  traceDailyCap: 50,
  traceAllowedUserIds: [], // seeded with the owner's auth user id in the config table
};
