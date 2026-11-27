// Scanner ingest orchestration — polls a radio-calls source, transcribes each
// call, extracts a dispatch, and upserts fire leads through the SAME path as
// every other source (buildRow + Store from poll_core). Pure of any specific
// vendor: the Calls source and the transcriber are injected ports, so the
// Broadcastify/Whisper adapters live in the serve wrapper and this stays testable.

import { toScored } from "./scoring.ts";
import { buildRow, type Store } from "./poll_core.ts";
import { dispatchToIncident, extractDispatch } from "./scanner_extract.ts";

export type Call = { id: string; timestamp: string; audioUrl: string; channelLabel?: string };

export interface CallsClient {
  /** Recent calls after `sinceId` (null = most recent page), plus the new cursor. */
  listNewCalls(sinceId: string | null): Promise<{ calls: Call[]; cursor: string | null }>;
}

export interface Transcriber {
  transcribe(call: Call): Promise<string>;
}

export type ScannerDeps = {
  calls: CallsClient;
  transcriber: Transcriber;
  store: Store;
  now: () => Date;
  sinceId: string | null;
  agencyId: string;
  defaultCity: string | null;
};

function chicagoDay(iso: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Chicago",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(iso));
}

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

/**
 * Stable incident id for a dispatched address on a given Central-time day, so the
 * many radio transmissions about one fire collapse onto one incident row.
 */
export function scannerIncidentId(agencyId: string, address: string, iso: string): string {
  return `${slug(agencyId)}-${chicagoDay(iso)}-${slug(address)}`;
}

/**
 * Cap a run to the oldest `max` calls so a single invocation never exceeds its
 * time/cost budget (transcription is sequential). When capped, the cursor points
 * at the LAST KEPT call so the next run continues the backlog instead of skipping
 * ahead. `calls` must be sorted ascending by timestamp.
 */
export function capRun(
  calls: Call[],
  fullCursor: string | null,
  max: number,
): { calls: Call[]; cursor: string | null } {
  if (calls.length <= max) return { calls, cursor: fullCursor };
  const kept = calls.slice(0, max);
  const lastTs = Math.floor(Date.parse(kept[kept.length - 1].timestamp) / 1000);
  return { calls: kept, cursor: String(lastTs) };
}

export async function runScannerIngest(
  deps: ScannerDeps,
): Promise<{ processed: number; leads: number; cursor: string | null }> {
  const cfg = await deps.store.loadConfig();
  const { calls, cursor } = await deps.calls.listNewCalls(deps.sinceId);
  let leads = 0;

  for (const call of calls) {
    let transcript: string;
    try {
      transcript = await deps.transcriber.transcribe(call);
    } catch {
      continue; // a single bad transcription never stops the batch
    }

    const d = extractDispatch(transcript);
    if (d === null || d.address === null) continue; // need a traceable address to be a lead

    const id = scannerIncidentId(deps.agencyId, d.address, call.timestamp);
    const raw = dispatchToIncident(d, id, call.timestamp, deps.defaultCity);
    const scored = toScored(raw!, cfg);
    if (scored === null) continue; // non-capture type (medical, vehicle, ...) dropped

    const existing = await deps.store.getExisting(id);
    await deps.store.upsertIncident(buildRow(deps.agencyId, scored, existing, deps.now(), transcript));
    leads++;
  }

  await deps.store.recordRun({ agencyId: deps.agencyId, ok: true, incidentCount: leads });
  return { processed: calls.length, leads, cursor };
}

// ---- Multi-county orchestration ----
// The scanner covers several counties (Winnebago + its neighbours that carry
// Fire Dispatch on Broadcastify Calls). Each county has its OWN call stream and
// therefore its OWN cursor; one county's bad run must never move another's
// cursor or stop the batch.

/**
 * `scan` spends money per call (Broadcastify credits + Whisper), so it must not be
 * publicly invocable. Authorized only when a trigger secret is configured AND the
 * caller presents the exact match. Fails CLOSED: an unconfigured secret denies.
 */
export function scanAuthorized(provided: string | null, expected: string | null): boolean {
  if (!expected) return false;
  return provided === expected;
}

export type CountyCfg = { ctid: string; agencyId: string; city: string };

export type CountyResult = {
  ctid: string;
  agencyId: string;
  processed: number;
  leads: number;
  cursor: string | null;
  ok: boolean;
  error?: string;
};

export type ScannerCountiesDeps = {
  counties: CountyCfg[];
  /** Per-county cursor, keyed by ctid. A missing key = first run for that county. */
  cursors: Record<string, string | null>;
  /** Runs one county past its cursor (the serve wrapper injects the real ingest). */
  runCounty: (
    county: CountyCfg,
    sinceId: string | null,
  ) => Promise<{ processed: number; leads: number; cursor: string | null }>;
};

export async function runScannerCounties(
  deps: ScannerCountiesDeps,
): Promise<{ perCounty: CountyResult[]; cursors: Record<string, string | null>; processed: number; leads: number }> {
  // Counties run CONCURRENTLY: each county transcribes its calls sequentially, so
  // the invocation's wall-clock is bounded by the busiest single county rather than
  // the sum — which keeps a 6-market run inside the edge-function time budget.
  const perCounty = await Promise.all(deps.counties.map(async (county): Promise<CountyResult> => {
    const sinceId = deps.cursors[county.ctid] ?? null;
    try {
      const r = await deps.runCounty(county, sinceId);
      return { ctid: county.ctid, agencyId: county.agencyId, processed: r.processed, leads: r.leads, cursor: r.cursor, ok: true };
    } catch (e) {
      // Leave this county's cursor untouched so the next run re-pulls the same window.
      return {
        ctid: county.ctid,
        agencyId: county.agencyId,
        processed: 0,
        leads: 0,
        cursor: sinceId,
        ok: false,
        error: e instanceof Error ? e.message : String(e),
      };
    }
  }));

  const nextCursors: Record<string, string | null> = { ...deps.cursors };
  let processed = 0;
  let leads = 0;
  for (const r of perCounty) {
    processed += r.processed;
    leads += r.leads;
    if (r.ok && r.cursor !== null) nextCursors[r.ctid] = r.cursor; // advance only a healthy county with a real cursor
  }

  return { perCounty, cursors: nextCursors, processed, leads };
}
