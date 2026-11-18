import { assert, assertEquals } from "jsr:@std/assert@1";
import {
  type Call,
  type CallsClient,
  runScannerIngest,
  scannerIncidentId,
  type Transcriber,
} from "./scanner_ingest.ts";
import { DEFAULT_CONFIG } from "./config.ts";
import type { ExistingIncident, IncidentRow, RunRecord, Store } from "./poll_core.ts";

class FakeStore implements Store {
  upserts: IncidentRow[] = [];
  runs: RunRecord[] = [];
  existing = new Map<string, ExistingIncident>();
  loadConfig() {
    return Promise.resolve(DEFAULT_CONFIG);
  }
  loadAgencies() {
    return Promise.resolve([]);
  }
  getExisting(id: string) {
    return Promise.resolve(this.existing.get(id) ?? null);
  }
  upsertIncident(row: IncidentRow) {
    this.upserts.push(row);
    return Promise.resolve();
  }
  recordRun(r: RunRecord) {
    this.runs.push(r);
    return Promise.resolve();
  }
}

function fakeCalls(calls: Call[], cursor: string | null): CallsClient {
  return { listNewCalls: () => Promise.resolve({ calls, cursor }) };
}
function fakeTranscriber(map: Record<string, string>): Transcriber {
  return { transcribe: (c: Call) => Promise.resolve(map[c.id] ?? "") };
}

const call = (id: string, ts: string): Call => ({ id, timestamp: ts, audioUrl: `https://x/${id}.m4a` });

Deno.test("scannerIncidentId is stable per address+day and varies otherwise", () => {
  const a = scannerIncidentId("WF", "4905 South Wilton Place", "2026-11-16T20:00:00Z");
  const b = scannerIncidentId("WF", "4905 South Wilton Place", "2026-11-16T22:30:00Z");
  const c = scannerIncidentId("WF", "4905 South Wilton Place", "2026-11-17T20:00:00Z");
  assertEquals(a, b); // same Central day -> same id
  assert(a !== c); // different day -> different id
});

Deno.test("ingest transcribes, extracts, scores, and upserts only fire leads", async () => {
  const store = new FakeStore();
  const calls = [call("c1", "2026-11-16T20:00:00Z"), call("c3", "2026-11-16T20:05:00Z"), call("c4", "2026-11-16T20:10:00Z")];
  const transcripts = {
    c1: "Engine 3, Truck 3, Battalion 1, structure fire, 4905 South Wilton Place",
    c3: "Medic 5 respond to a sick person, 100 East Main Street",
    c4: "Engine 7 back in service at quarters",
  };
  const res = await runScannerIngest({
    calls: fakeCalls(calls, "cursor-42"),
    transcriber: fakeTranscriber(transcripts),
    store,
    now: () => new Date("2026-11-16T20:11:00Z"),
    sinceId: null,
    agencyId: "WINNEBAGO_FIRE",
    defaultCity: "Rockford",
  });

  assertEquals(res.processed, 3);
  assertEquals(res.leads, 1); // only c1 is a fire lead; c3 medical dropped, c4 no incident
  assertEquals(store.upserts.length, 1);
  assertEquals(store.upserts[0].call_type, "SF");
  assertEquals(store.upserts[0].address, "4905 South Wilton Place");
  assertEquals(store.upserts[0].city, "Rockford");
  assertEquals(store.upserts[0].agency_id, "WINNEBAGO_FIRE");
  assertEquals(res.cursor, "cursor-42");
  assertEquals(store.runs.length, 1);
  assertEquals(store.runs[0].ok, true);
});

Deno.test("repeated transmissions of the same fire collapse to one incident id", async () => {
  const store = new FakeStore();
  const calls = [call("c1", "2026-11-16T20:00:00Z"), call("c2", "2026-11-16T20:03:00Z")];
  const transcripts = {
    c1: "Engine 3, structure fire, 4905 South Wilton Place",
    c2: "Battalion 1 on scene, 4905 South Wilton Place, fire showing",
  };
  await runScannerIngest({
    calls: fakeCalls(calls, "c2"),
    transcriber: fakeTranscriber(transcripts),
    store,
    now: () => new Date("2026-11-16T20:03:30Z"),
    sinceId: null,
    agencyId: "WINNEBAGO_FIRE",
    defaultCity: "Rockford",
  });
  const ids = new Set(store.upserts.map((u) => u.pulsepoint_id));
  assertEquals(store.upserts.length, 2); // two transmissions processed
  assertEquals(ids.size, 1); // but they target one incident row
});
