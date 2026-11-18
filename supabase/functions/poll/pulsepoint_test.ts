import { assert, assertEquals } from "jsr:@std/assert@1";
import { decodePayload, type RawIncident } from "./pulsepoint.ts";

const activeFire = JSON.parse(
  Deno.readTextFileSync(
    new URL("../../../fixtures/pulsepoint/lafd_central_active_fire.decoded.json", import.meta.url),
  ),
);
const ordinary = JSON.parse(
  Deno.readTextFileSync(
    new URL("../../../fixtures/pulsepoint/lafd_central_ordinary.decoded.json", import.meta.url),
  ),
);

Deno.test("decodePayload returns incidents with required fields", () => {
  const incidents = decodePayload(activeFire);
  assert(incidents.length >= 1, "expected at least one incident");
  for (const i of incidents) {
    assert(i.id.length > 0, `incident id must be non-empty, got ${JSON.stringify(i.id)}`);
    assert(i.type.length > 0, `incident type must be non-empty, got ${JSON.stringify(i.type)}`);
    assert(!Number.isNaN(Date.parse(i.receivedAt)), `receivedAt must parse, got ${i.receivedAt}`);
  }
});

Deno.test("decodePayload preserves units", () => {
  const incidents = decodePayload(activeFire);
  const sf = incidents.find((i) => i.id === "a1-sf") as RawIncident;
  assertEquals(sf.units.length, 3);
  assertEquals(sf.units[0].id, "E34");
  assertEquals(sf.units[0].status, "AK");
});

Deno.test("decodePayload combines active and recent", () => {
  const incidents = decodePayload(activeFire);
  const ids = incidents.map((i) => i.id).sort();
  assertEquals(ids, ["a1-sf", "r1-gf"]);
});

Deno.test("decodePayload tolerates missing address", () => {
  const incidents = decodePayload(ordinary);
  const me = incidents.find((i) => i.id === "b1-me") as RawIncident;
  assertEquals(me.address, null);
  assertEquals(me.city, null);
  assertEquals(me.units, []);
  assertEquals(me.lat, null);
});

Deno.test("decodePayload splits address and city, parses coords, nulls empty closedAt", () => {
  const incidents = decodePayload(activeFire);
  const sf = incidents.find((i) => i.id === "a1-sf") as RawIncident;
  assertEquals(sf.address, "4905 S WILTON PL");
  assertEquals(sf.city, "Los Angeles");
  assertEquals(sf.lat, 34.0005);
  assertEquals(sf.lon, -118.3176);
  assertEquals(sf.closedAt, null);
  const gf = incidents.find((i) => i.id === "r1-gf") as RawIncident;
  assertEquals(gf.closedAt, "2026-11-15T06:25:00Z");
});

Deno.test("decodePayload handles freeway address without a comma", () => {
  const incidents = decodePayload(ordinary);
  const fwy = incidents.find((i) => i.id === "b2-wsf") as RawIncident;
  assertEquals(fwy.address, "1490 SB 405 FWY");
  assertEquals(fwy.city, null);
});
