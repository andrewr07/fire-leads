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
    await deps.store.upsertIncident(buildRow(deps.agencyId, scored, existing, deps.now()));
    leads++;
  }

  await deps.store.recordRun({ agencyId: deps.agencyId, ok: true, incidentCount: leads });
  return { processed: calls.length, leads, cursor };
}
