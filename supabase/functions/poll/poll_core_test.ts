import { assert, assertEquals } from "jsr:@std/assert@1";
import { runPoll, type ExistingIncident, type IncidentRow, type Store } from "./poll_core.ts";
import { DEFAULT_CONFIG } from "./config.ts";
import type { RawIncident } from "./pulsepoint.ts";

function raw(id: string, type: string, extra: Partial<RawIncident> = {}): RawIncident {
  return {
    id,
    type,
    address: extra.address ?? "123 TEST ST",
    city: "Los Angeles",
    lat: 34,
    lon: -118,
    receivedAt: extra.receivedAt ?? "2026-11-15T07:00:00Z",
    closedAt: extra.closedAt ?? null,
    units: extra.units ?? [],
  };
}

class FakeStore implements Store {
  upserts: IncidentRow[] = [];
  runs: { agencyId: string; ok: boolean; incidentCount: number; error?: string }[] = [];
  existing = new Map<string, ExistingIncident>();

  loadConfig() {
    return Promise.resolve(DEFAULT_CONFIG);
  }
  loadAgencies() {
    return Promise.resolve(this.agencyIds.map((id) => ({ id })));
  }
  getExisting(id: string) {
    return Promise.resolve(this.existing.get(id) ?? null);
  }
  upsertIncident(row: IncidentRow) {
    this.upserts.push(row);
    return Promise.resolve();
  }
  recordRun(run: { agencyId: string; ok: boolean; incidentCount: number; error?: string }) {
    this.runs.push(run);
    return Promise.resolve();
  }
  constructor(public agencyIds: string[]) {}
}

const noSleep = () => Promise.resolve();

Deno.test("one agency failure does not stop the others", async () => {
  const store = new FakeStore(["A1", "A2", "A3"]);
  const fetchAgency = (id: string): Promise<RawIncident[]> => {
    if (id === "A2") return Promise.reject(new Error("boom"));
    return Promise.resolve([raw(`${id}-1`, "SF")]);
  };
  const { perAgency } = await runPoll({ fetchAgency, store, now: () => new Date(), sleep: noSleep });

  assertEquals(perAgency.map((p) => p.ok), [true, false, true]);
  assertEquals(store.upserts.map((u) => u.pulsepoint_id).sort(), ["A1-1", "A3-1"]);
  assertEquals(store.runs.map((r) => r.ok), [true, false, true]);
  assertEquals(store.runs[1].error, "boom");
});

Deno.test("heartbeat written once per agency", async () => {
  const store = new FakeStore(["A1", "A2", "A3"]);
  const fetchAgency = () => Promise.resolve([]);
  await runPoll({ fetchAgency, store, now: () => new Date(), sleep: noSleep });
  assertEquals(store.runs.length, 3);
  assertEquals(store.runs.every((r) => r.ok), true);
});

Deno.test("non-capture types never reach upsert", async () => {
  const store = new FakeStore(["A1"]);
  const fetchAgency = () => Promise.resolve([raw("v1", "VF"), raw("m1", "ME"), raw("s1", "SF")]);
  await runPoll({ fetchAgency, store, now: () => new Date(), sleep: noSleep });
  assertEquals(store.upserts.map((u) => u.pulsepoint_id), ["s1"]);
});

Deno.test("new incident seeds type_history with its current type", async () => {
  const store = new FakeStore(["A1"]);
  const fetchAgency = () => Promise.resolve([raw("i1", "SF")]);
  await runPoll({ fetchAgency, store, now: () => new Date(), sleep: noSleep });
  assertEquals(store.upserts[0].type_history, ["SF"]);
  // first_seen_at must not be written (immutable; DB default handles insert)
  assert(!("first_seen_at" in store.upserts[0]));
});

Deno.test("re-typed incident appends to type_history", async () => {
  const store = new FakeStore(["A1"]);
  store.existing.set("i1", {
    call_type: "SI",
    type_history: ["SI"],
    first_seen_at: "2026-11-15T06:00:00Z",
    closed_at: null,
  });
  const fetchAgency = () => Promise.resolve([raw("i1", "SF")]);
  await runPoll({ fetchAgency, store, now: () => new Date(), sleep: noSleep });

  const row = store.upserts[0];
  assertEquals(row.call_type, "SF");
  assertEquals(row.tier, 1);
  assertEquals(row.type_history, ["SI", "SF"]);
});

Deno.test("unchanged type does not duplicate history", async () => {
  const store = new FakeStore(["A1"]);
  store.existing.set("i1", {
    call_type: "SF",
    type_history: ["SF"],
    first_seen_at: "2026-11-15T06:00:00Z",
    closed_at: null,
  });
  const fetchAgency = () => Promise.resolve([raw("i1", "SF", { units: [{ id: "E1", status: "OS" }] })]);
  await runPoll({ fetchAgency, store, now: () => new Date(), sleep: noSleep });
  assertEquals(store.upserts[0].type_history, ["SF"]);
  assertEquals(store.upserts[0].unit_count, 1);
});
