// Poll orchestration — pure of Supabase/Deno specifics. index.ts builds a Store
// from a real SupabaseClient and calls runPoll. Split out so the per-agency
// isolation + upsert semantics are tested without stubbing supabase-js chains.

import type { Config } from "./config.ts";
import type { RawIncident } from "./pulsepoint.ts";
import { toScored } from "./scoring.ts";

export type ExistingIncident = {
  call_type: string;
  type_history: string[];
  first_seen_at: string;
  closed_at: string | null;
};

export type IncidentRow = {
  pulsepoint_id: string;
  agency_id: string;
  call_type: string;
  tier: 1 | 2;
  type_history: string[];
  address: string | null;
  city: string | null;
  lat: number | null;
  lon: number | null;
  units: { id: string; status: string | null }[];
  unit_count: number;
  received_at: string;
  closed_at: string | null;
  duration_min: number | null;
  score: number;
  traceable: boolean;
  last_seen_at: string;
  transcript: string | null; // scanner source: the raw ASR text, for auditing. null for feed sources.
  raw: unknown;
  // NOTE: first_seen_at is intentionally absent — immutable, DB default on insert.
};

export type RunRecord = { agencyId: string; ok: boolean; incidentCount: number; error?: string };

export interface Store {
  loadConfig(): Promise<Config>;
  loadAgencies(): Promise<{ id: string }[]>;
  getExisting(pulsepointId: string): Promise<ExistingIncident | null>;
  upsertIncident(row: IncidentRow): Promise<void>;
  recordRun(run: RunRecord): Promise<void>;
}

export type PollDeps = {
  fetchAgency: (agencyId: string) => Promise<RawIncident[]>;
  store: Store;
  now: () => Date;
  sleep?: (ms: number) => Promise<void>;
};

export function buildRow(
  agencyId: string,
  scored: NonNullable<ReturnType<typeof toScored>>,
  existing: ExistingIncident | null,
  now: Date,
  transcript: string | null = null,
): IncidentRow {
  const typeChanged = existing !== null && existing.call_type !== scored.type;
  const type_history = existing === null
    ? [scored.type]
    : (typeChanged ? [...existing.type_history, scored.type] : existing.type_history);

  return {
    pulsepoint_id: scored.id,
    agency_id: agencyId,
    call_type: scored.type,
    tier: scored.tier,
    type_history,
    address: scored.address,
    city: scored.city,
    lat: scored.lat,
    lon: scored.lon,
    units: scored.units,
    unit_count: scored.unitCount,
    received_at: scored.receivedAt,
    closed_at: scored.closedAt,
    duration_min: scored.durationMin,
    score: scored.score,
    traceable: scored.traceable,
    last_seen_at: now.toISOString(),
    transcript,
    raw: scored,
  };
}

export async function runPoll(deps: PollDeps): Promise<{ perAgency: RunRecord[] }> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const cfg = await deps.store.loadConfig();
  const agencies = await deps.store.loadAgencies();
  const perAgency: RunRecord[] = [];

  for (let idx = 0; idx < agencies.length; idx++) {
    const agencyId = agencies[idx].id;
    try {
      const raws = await deps.fetchAgency(agencyId);
      let count = 0;
      for (const r of raws) {
        const scored = toScored(r, cfg);
        if (scored === null) continue;
        const existing = await deps.store.getExisting(r.id);
        await deps.store.upsertIncident(buildRow(agencyId, scored, existing, deps.now()));
        count++;
      }
      const rec: RunRecord = { agencyId, ok: true, incidentCount: count };
      await deps.store.recordRun(rec);
      perAgency.push(rec);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      const rec: RunRecord = { agencyId, ok: false, incidentCount: 0, error: message };
      await deps.store.recordRun(rec);
      perAgency.push(rec);
    }
    if (idx < agencies.length - 1) await sleep(1000); // polite ~1s spacing
  }

  return { perAgency };
}
