import { assert, assertEquals } from "jsr:@std/assert@1";
import { parseLafdRss } from "./lafd_rss.ts";
import { toScored } from "./scoring.ts";
import { DEFAULT_CONFIG } from "./config.ts";
import type { RawIncident } from "./pulsepoint.ts";

const xml = Deno.readTextFileSync(new URL("../../../fixtures/lafd/sample.xml", import.meta.url));
const items = parseLafdRss(xml);

function byId(id: string): RawIncident {
  return items.find((i) => i.id === id) as RawIncident;
}

Deno.test("parses all RSS items with incident number ids", () => {
  assertEquals(items.length, 4);
  assertEquals(items.map((i) => i.id).sort(), ["1120", "1140", "1151", "1162"]);
});

Deno.test("maps a plain Structure Fire to SF with address, city, units", () => {
  const sf = byId("1140");
  assertEquals(sf.type, "SF");
  assertEquals(sf.address, "317 W 52nd Pl");
  assertEquals(sf.city, "South Los Angeles");
  assertEquals(sf.units.length, 10);
});

Deno.test("maps a Greater Alarm Structure Fire to the confirmed code WSF", () => {
  assertEquals(byId("1120").type, "WSF");
  assertEquals(byId("1120").units.length, 15);
});

Deno.test("non-fire incident types are left untranslated so scoring drops them", () => {
  assertEquals(byId("1151").type, "Hiker Rescue");
  assertEquals(toScored(byId("1151"), DEFAULT_CONFIG), null);
  assertEquals(byId("1162").type, "Vehicle Fire");
  assertEquals(toScored(byId("1162"), DEFAULT_CONFIG), null);
});

Deno.test("receivedAt is a parseable timestamp from the title date + incident time", () => {
  const sf = byId("1140");
  assert(!Number.isNaN(Date.parse(sf.receivedAt)), `unparseable: ${sf.receivedAt}`);
});

Deno.test("end-to-end: the structure fires score as Tier 1 leads, the rest drop", () => {
  const leads = items.map((i) => toScored(i, DEFAULT_CONFIG)).filter((s) => s !== null);
  assertEquals(leads.length, 2);
  const wsf = leads.find((l) => l!.id === "1120")!;
  assertEquals(wsf.tier, 1);
  assert(wsf.score >= 70, `greater-alarm fire should be Hot, got ${wsf.score}`);
  assertEquals(wsf.traceable, true);
});
