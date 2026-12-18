import { assert, assertEquals } from "jsr:@std/assert@1";
import {
  fetchSeattleIncidents,
  mapSeattleType,
  parseSeattleIncidents,
  type SeattleRecord,
  seattleLocalToIso,
} from "./seattle_fire.ts";
import { toScored } from "./scoring.ts";
import { DEFAULT_CONFIG } from "./config.ts";

const SAMPLE: SeattleRecord[] = [
  { incident_number: "F260181213", type: "Fire in Building", address: "2318 2nd Ave", datetime: "2026-12-18T14:40:00.000", latitude: "47.613", longitude: "-122.344" },
  { incident_number: "F260181210", type: "Fire in Single Family Res", address: "924 N 143rd St", datetime: "2026-12-18T09:05:00.000", latitude: "47.733", longitude: "-122.349" },
  { incident_number: "F260181201", type: "Chimney Fire", address: "6th Ave / Olive Way", datetime: "2026-12-18T07:15:00.000", latitude: "47.612", longitude: "-122.333" },
  { incident_number: "F260181200", type: "Auto Fire Alarm", address: "2319 1st Ave", datetime: "2026-12-18T06:50:00.000", latitude: "47.612", longitude: "-122.344" },
  { incident_number: "F260181199", type: "Aid Response", address: "2812 Mount St Helens Pl S", datetime: "2026-12-18T06:40:00.000", latitude: "47.578", longitude: "-122.286" },
];

const items = parseSeattleIncidents(SAMPLE);
const byId = (id: string) => items.find((i) => i.id === id)!;

Deno.test("maps SFD fire types to capture codes", () => {
  assertEquals(mapSeattleType("Fire in Building"), "SF");
  assertEquals(mapSeattleType("Fire in Single Family Res"), "RF");
  assertEquals(mapSeattleType("Fire In A Highrise"), "CF");
  assertEquals(mapSeattleType("Chimney Fire"), "CHIM");
  assertEquals(mapSeattleType("Garage Fire"), "SF");
});

Deno.test("non-fire / alarm types are passed through untranslated so scoring drops them", () => {
  assertEquals(mapSeattleType("Auto Fire Alarm"), "Auto Fire Alarm");
  assertEquals(mapSeattleType("Aid Response"), "Aid Response");
  assertEquals(toScored(byId("F260181200"), DEFAULT_CONFIG), null);
  assertEquals(toScored(byId("F260181199"), DEFAULT_CONFIG), null);
});

Deno.test("parses address, coords, id, and stamps Seattle, WA", () => {
  const sf = byId("F260181213");
  assertEquals(sf.type, "SF");
  assertEquals(sf.address, "2318 2nd Ave");
  assertEquals(sf.city, "Seattle, WA");
  assertEquals(sf.lat, 47.613);
  assertEquals(sf.lon, -122.344);
  assertEquals(sf.units.length, 0);
});

Deno.test("keeps intersection addresses (untraceable but recorded)", () => {
  assertEquals(byId("F260181201").address, "6th Ave / Olive Way");
});

Deno.test("datetime converts Pacific-local to UTC (PST = +8h)", () => {
  assertEquals(seattleLocalToIso("2026-12-18T14:40:00.000"), "2026-12-18T22:40:00.000Z");
  assert(!Number.isNaN(Date.parse(byId("F260181213").receivedAt)));
});

Deno.test("end-to-end: the real fires become Tier 1 leads, alarms + aid drop", () => {
  const leads = items.map((i) => toScored(i, DEFAULT_CONFIG)).filter((s) => s !== null);
  // Fire in Building (SF), Fire in Single Family Res (RF), Chimney Fire (CHIM) = 3
  assertEquals(leads.length, 3);
  const sf = leads.find((l) => l!.id === "F260181213")!;
  assertEquals(sf.tier, 1);
  assertEquals(sf.traceable, true); // "2318 2nd Ave" has a house number
});

Deno.test("fetch builds a type-filtered, recent, ordered SODA query", async () => {
  let captured = "";
  const fakeFetch = ((url: string) => {
    captured = url;
    return Promise.resolve(new Response(JSON.stringify(SAMPLE), { status: 200 }));
  }) as unknown as typeof fetch;
  const res = await fetchSeattleIncidents({
    fetchImpl: fakeFetch,
    now: () => new Date("2026-12-18T23:00:00Z"),
  });
  assert(captured.includes("data.seattle.gov"));
  assert(captured.includes("Fire%20in%20Building"));
  assert(captured.includes("datetime%20%3E")); // "datetime >" encoded
  assertEquals(res.length, 5);
});
