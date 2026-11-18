import { assert, assertEquals } from "jsr:@std/assert@1";
import { DEFAULT_CONFIG } from "./config.ts";
import { classify, isTraceable, laDay, scoreIncident, severityLabel, toScored } from "./scoring.ts";
import type { RawIncident } from "./pulsepoint.ts";

const CFG = DEFAULT_CONFIG;

function raw(partial: Partial<RawIncident> & { type: string }): RawIncident {
  return {
    id: "x",
    type: partial.type,
    address: partial.address ?? "123 TEST ST",
    city: partial.city ?? "Los Angeles",
    lat: partial.lat ?? 34,
    lon: partial.lon ?? -118,
    receivedAt: partial.receivedAt ?? "2026-11-15T07:00:00Z",
    closedAt: partial.closedAt ?? null,
    units: partial.units ?? [],
  };
}

function units(n: number) {
  return Array.from({ length: n }, (_, i) => ({ id: `U${i}`, status: "OS" }));
}

Deno.test("confirmed fire, 16 units, 90 min on scene is Hot", () => {
  const i = raw({
    type: "WSF",
    units: units(16),
    receivedAt: "2026-11-15T07:00:00Z",
    closedAt: "2026-11-15T08:30:00Z",
  });
  const score = scoreIncident(i, 1, CFG);
  assert(score >= 70, `expected >= 70, got ${score}`);
  assertEquals(severityLabel(score, CFG), "Hot");
});

Deno.test("plain SF with no units or duration scores base 35", () => {
  assertEquals(scoreIncident(raw({ type: "SF" }), 1, CFG), 35);
});

Deno.test("quick-clear low-unit incident is halved", () => {
  const i = raw({
    type: "SF",
    units: units(2),
    receivedAt: "2026-11-15T07:00:00Z",
    closedAt: "2026-11-15T07:12:00Z",
  });
  // (35 base + 6 units + 2 duration) / 2 = 21.5 -> 22
  assertEquals(scoreIncident(i, 1, CFG), 22);
});

Deno.test("vehicle fire is dropped by classify", () => {
  assertEquals(classify("VF", CFG), null);
});

Deno.test("fire alarm is tier 2 and scores low", () => {
  assertEquals(classify("FA", CFG), 2);
  assert(scoreIncident(raw({ type: "FA" }), 2, CFG) < 40);
});

Deno.test("confirmed and plain fire codes classify as tier 1", () => {
  for (const t of ["SF", "RF", "CF", "WSF", "WRF", "WCF", "WF", "AF", "CHIM", "ELF", "EX", "SC", "TCS"]) {
    assertEquals(classify(t, CFG), 1, `${t} should be tier 1`);
  }
});

Deno.test("freeway address is untraceable", () => {
  assertEquals(isTraceable("1490 SB 405 FWY"), false);
});

Deno.test("UCLA placeholder address is untraceable", () => {
  assertEquals(isTraceable("57 UCLA XX"), false);
});

Deno.test("normal street address is traceable", () => {
  assertEquals(isTraceable("4905 S WILTON PL"), true);
});

Deno.test("address without a house number is untraceable", () => {
  assertEquals(isTraceable("WILSHIRE BLVD / VERMONT AVE"), false);
  assertEquals(isTraceable(null), false);
});

Deno.test("laDay buckets a late-night UTC time into the LA calendar day", () => {
  assertEquals(laDay("2026-11-16T07:50:00Z"), "2026-11-15");
});

Deno.test("toScored drops non-capture types and assembles capture ones", () => {
  assertEquals(toScored(raw({ type: "VF" }), CFG), null);
  const s = toScored(raw({ type: "WSF", units: units(3), address: "4905 S WILTON PL" }), CFG);
  assert(s !== null);
  assertEquals(s!.tier, 1);
  assertEquals(s!.unitCount, 3);
  assertEquals(s!.traceable, true);
  assert(s!.score > 0);
});
