import { assertEquals } from "jsr:@std/assert@1";
import { callCue, marketFor, plainType, severityLabel } from "./leads.js";

Deno.test("plainType translates known codes and passes unknown through", () => {
  assertEquals(plainType("SF"), "Single-family / structure fire");
  assertEquals(plainType("CF"), "Commercial building fire");
  assertEquals(plainType("CHIM"), "Chimney fire");
  assertEquals(plainType("ZZ"), "ZZ");
});

Deno.test("marketFor rolls agencies and counties up to clean markets", () => {
  assertEquals(marketFor({ agency_id: "LAFD", city: "Reseda" }), "Los Angeles");
  assertEquals(marketFor({ agency_id: "SEATTLE_FIRE", city: "Seattle, WA" }), "Seattle");
  assertEquals(marketFor({ agency_id: "SCAN_WINNEBAGO", city: "Winnebago County, IL" }), "Rockford");
  assertEquals(marketFor({ agency_id: "SCAN_LUCAS", city: "Lucas County, OH" }), "Toledo");
  assertEquals(marketFor({ agency_id: "SCAN_GENESEE", city: "Genesee County, MI" }), "Flint");
});

Deno.test("marketFor falls back to the raw city when unmapped", () => {
  assertEquals(marketFor({ agency_id: "UNKNOWN", city: "Springfield, XX" }), "Springfield, XX");
  assertEquals(marketFor({ agency_id: "UNKNOWN", city: "" }), "Other");
});

Deno.test("severityLabel buckets on the configured thresholds", () => {
  assertEquals(severityLabel(75), "Hot");
  assertEquals(severityLabel(40), "Warm");
  assertEquals(severityLabel(39), "Cold");
});

Deno.test("callCue gives the restoration angle, flagging Hot leads", () => {
  const warm = callCue({ call_type: "SF", score: 40 });
  assertEquals(warm.includes("mitigation"), true);
  assertEquals(warm.startsWith("Major incident."), false);

  const hot = callCue({ call_type: "WCF", score: 85 });
  assertEquals(hot.startsWith("Major incident."), true);
});
