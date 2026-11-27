import { assert, assertEquals } from "jsr:@std/assert@1";
import {
  type Call,
  type CallsClient,
  capRun,
  type CountyCfg,
  runScannerCounties,
  runScannerIngest,
  scannerIncidentId,
  scanAuthorized,
  type Transcriber,
} from "./scanner_ingest.ts";

Deno.test("scanAuthorized: only an exact match against a configured secret passes", () => {
  assertEquals(scanAuthorized("s3cret", "s3cret"), true);
  assertEquals(scanAuthorized("wrong", "s3cret"), false);
  assertEquals(scanAuthorized(null, "s3cret"), false); // no header
  assertEquals(scanAuthorized("s3cret", null), false); // not configured -> locked
  assertEquals(scanAuthorized("", ""), false); // empty both -> locked
});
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

Deno.test("capRun: under the cap returns every call and leaves the cursor as-is", () => {
  const calls = [call("a", "2026-11-16T20:00:00Z"), call("b", "2026-11-16T20:05:00Z")];
  const r = capRun(calls, "9999", 60);
  assertEquals(r.calls.length, 2);
  assertEquals(r.cursor, "9999"); // full cursor preserved
});

Deno.test("capRun: over the cap keeps the oldest N and points the cursor at the last kept call", () => {
  // Three calls, cap 2 -> keep the two oldest; cursor = unix ts of the 2nd.
  const calls = [
    call("a", "2026-11-16T20:00:00Z"),
    call("b", "2026-11-16T20:05:00Z"),
    call("c", "2026-11-16T20:10:00Z"),
  ];
  const r = capRun(calls, "9999", 2);
  assertEquals(r.calls.map((c) => c.id), ["a", "b"]); // oldest two
  assertEquals(r.cursor, String(Math.floor(Date.parse("2026-11-16T20:05:00Z") / 1000)));
  assert(r.cursor !== "9999"); // not the full-batch cursor -> next run resumes the backlog
});

const counties: CountyCfg[] = [
  { ctid: "691", agencyId: "WINNEBAGO_FIRE", city: "Rockford" },
  { ctid: "594", agencyId: "BOONE_FIRE", city: "Belvidere" },
];

Deno.test("runScannerCounties: each county runs with ITS OWN cursor; results aggregate", async () => {
  const seen: Record<string, string | null> = {};
  const res = await runScannerCounties({
    counties,
    cursors: { "691": "100", "594": "200" },
    runCounty: (c, sinceId) => {
      seen[c.ctid] = sinceId;
      return Promise.resolve({ processed: c.ctid === "691" ? 5 : 2, leads: c.ctid === "691" ? 2 : 1, cursor: c.ctid === "691" ? "150" : "250" });
    },
  });

  assertEquals(seen["691"], "100"); // Winnebago got Winnebago's cursor
  assertEquals(seen["594"], "200"); // Boone got Boone's cursor, not Winnebago's
  assertEquals(res.processed, 7);
  assertEquals(res.leads, 3);
  assertEquals(res.cursors, { "691": "150", "594": "250" }); // both advanced
  assertEquals(res.perCounty.every((p) => p.ok), true);
});

Deno.test("runScannerCounties: a missing cursor means first run (null) for that county", async () => {
  const seen: Record<string, string | null> = {};
  await runScannerCounties({
    counties,
    cursors: { "691": "100" }, // 594 absent
    runCounty: (c, sinceId) => {
      seen[c.ctid] = sinceId;
      return Promise.resolve({ processed: 0, leads: 0, cursor: null });
    },
  });
  assertEquals(seen["691"], "100");
  assertEquals(seen["594"], null);
});

Deno.test("runScannerCounties: one county failing never stops the rest, and preserves its cursor", async () => {
  const res = await runScannerCounties({
    counties,
    cursors: { "691": "100", "594": "200" },
    runCounty: (c) => {
      if (c.ctid === "691") throw new Error("groups_ctid HTTP 500");
      return Promise.resolve({ processed: 3, leads: 1, cursor: "250" });
    },
  });

  const win = res.perCounty.find((p) => p.ctid === "691")!;
  const boone = res.perCounty.find((p) => p.ctid === "594")!;
  assertEquals(win.ok, false);
  assertEquals(win.error, "groups_ctid HTTP 500");
  assertEquals(boone.ok, true);
  assertEquals(boone.leads, 1);
  assertEquals(res.cursors["691"], "100"); // failed county's cursor unchanged
  assertEquals(res.cursors["594"], "250"); // healthy county advanced
  assertEquals(res.leads, 1);
});

Deno.test("runScannerCounties: a null returned cursor leaves the prior cursor in place", async () => {
  const res = await runScannerCounties({
    counties: [{ ctid: "691", agencyId: "WINNEBAGO_FIRE", city: "Rockford" }],
    cursors: { "691": "100" },
    runCounty: () => Promise.resolve({ processed: 0, leads: 0, cursor: null }),
  });
  assertEquals(res.cursors["691"], "100");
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
