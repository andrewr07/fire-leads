import { assert, assertEquals } from "jsr:@std/assert@1";
import { dispatchToIncident, extractDispatch } from "./scanner_extract.ts";
import { toScored } from "./scoring.ts";
import { DEFAULT_CONFIG } from "./config.ts";

Deno.test("extracts a structure fire with address and units", () => {
  const d = extractDispatch(
    "Engine 3, Truck 3, Rescue 3, Battalion 1, respond to a structure fire, 4905 South Wilton Place, cross of 49th",
  );
  assert(d !== null);
  assertEquals(d!.type, "SF");
  assertEquals(d!.address, "4905 South Wilton Place");
  assertEquals(d!.units.length, 4);
});

Deno.test("a working / multi-alarm commercial fire maps to the confirmed code", () => {
  const d = extractDispatch("Engine 9, working fire, commercial building, 1200 South Hope Street, second alarm");
  assert(d !== null);
  assertEquals(d!.type, "WCF");
});

Deno.test("residential fire maps to RF", () => {
  const d = extractDispatch("Engine 1 respond to a residential fire, 123 North Oak Avenue, smoke showing");
  assertEquals(d!.type, "RF");
});

Deno.test("vehicle fire is recognized but classified out as a non-lead", () => {
  const d = extractDispatch("Engine 7 respond to a vehicle fire, 1490 Southbound Interstate 90");
  assert(d !== null);
  assertEquals(d!.type, "VF");
  // freeway -> no house number -> address null
  assertEquals(d!.address, null);
});

Deno.test("medical calls are recognized but not captured as fire leads", () => {
  const d = extractDispatch("Medic 5 respond to a sick person, 100 East Main Street");
  assert(d !== null);
  assertEquals(toScored(dispatchToIncident(d!, "x", "2026-11-16T12:00:00Z")!, DEFAULT_CONFIG), null);
});

Deno.test("non-dispatch chatter yields nothing", () => {
  assertEquals(extractDispatch("Engine 3 is back in service at quarters"), null);
});

// Regression: fire-department boilerplate on the dispatch channel must not turn a
// medical call into a structure fire (observed false positives: a stroke and a
// "medical call" both scored as SF).
Deno.test("a medical call on the fire channel is NOT a fire lead", () => {
  const d = extractDispatch("Rockford Fire Department, Engine 2, respond to Stroke Charlie, 507 Glen Forest Drive");
  assert(d !== null);
  assertEquals(d!.type, "ME");
  assertEquals(toScored(dispatchToIncident(d!, "x", "2026-11-18T12:00:00Z")!, DEFAULT_CONFIG), null);
});

Deno.test("a 'medical call' on the fire channel is NOT a fire lead", () => {
  const d = extractDispatch("Harlem Fire Protection District, Engine 3, medical call, 7111 Bakari Road");
  assert(d !== null);
  assertEquals(d!.type, "ME");
  assertEquals(toScored(dispatchToIncident(d!, "x", "2026-11-18T12:00:00Z")!, DEFAULT_CONFIG), null);
});

// Regression: the street name must not swallow filler words before the real
// house number (observed: "2 respond to Stroke Charlie at 507 Glen Forest Drive").
Deno.test("address extraction skips filler and picks the real street number", () => {
  const d = extractDispatch("Engine 2 respond to a working fire at 507 Glen Forest Drive");
  assert(d !== null);
  assertEquals(d!.address, "507 Glen Forest Drive");
});

// Regression: dispatch audio repeats the apparatus assignment (dispatcher reads it
// twice, or two transmissions merge), which previously inflated the unit count and
// the severity score (Toledo: 8 real rigs counted as 17 -> score 65).
Deno.test("repeated apparatus mentions collapse to DISTINCT units", () => {
  const d = extractDispatch(
    "Engine 13, Engine 6, Rescue 6, working structure fire 1708 Star Avenue. Repeating: Engine 13, Engine 6, Rescue 6",
  )!;
  assertEquals(d.units.length, 3);
  assertEquals(d.units.map((u) => u.id).sort(), ["Engine 13", "Engine 6", "Rescue 6"]);
});

Deno.test("apparatus de-dup is case-insensitive and normalizes casing", () => {
  const d = extractDispatch("structure fire, 50 Hartley Road, Squad 4, squad 4, SQUAD 4, Engine 1, engine 1")!;
  assertEquals(d.units.length, 2);
  assertEquals(d.units.map((u) => u.id).sort(), ["Engine 1", "Squad 4"]);
});

Deno.test("dispatchToIncident builds a scorable Tier 1 lead for a structure fire", () => {
  const d = extractDispatch("Engine 3, Truck 3, Rescue 3, Battalion 1, structure fire, 4905 South Wilton Place")!;
  const raw = dispatchToIncident(d, "rockford-2026-11-16-4905-south-wilton-place", "2026-11-16T20:00:00Z");
  const scored = toScored(raw!, DEFAULT_CONFIG);
  assert(scored !== null);
  assertEquals(scored!.tier, 1);
  assertEquals(scored!.traceable, true);
  assert(scored!.score > 0);
});
