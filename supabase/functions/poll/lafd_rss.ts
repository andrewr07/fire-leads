// LAFD official alerts RSS adapter (https://lafd.org/alerts-rss.xml).
//
// A legitimate, license-clean alternative to PulsePoint: LAFD's own public
// incident feed, published as RSS (meant for automated polling), no key, no
// bot-block. Drops into the same seam as pulsepoint.ts — emits RawIncident[]
// with LAFD incident types translated to the capture codes scoring expects.
//
// Feed shape (per item): title "<Type> MM/DD/YYYY INC#NNNN"; description is a
// semicolon-delimited line: Type; INC#; HH:MMam/pm; Address; MAP:<a>; Neighborhood;
// narrative; FS n; Batt n; Bureau; Council District n; <unit list>; CHn; n; dispatcher.

import type { RawIncident } from "./pulsepoint.ts";

function decodeEntities(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}
function stripTags(s: string): string {
  return s.replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();
}

function laUtcOffsetHours(d: Date): number {
  const name = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", timeZoneName: "shortOffset" })
    .formatToParts(d).find((p) => p.type === "timeZoneName")?.value ?? "GMT-8";
  return Number(name.match(/GMT([+-]\d{1,2})/)?.[1] ?? -8);
}

function buildIso(mm: number, dd: number, yyyy: number, time: string): string {
  const tm = time.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
  let hh = 0, min = 0;
  if (tm) {
    hh = Number(tm[1]) % 12;
    if (/pm/i.test(tm[3])) hh += 12;
    min = Number(tm[2]);
  }
  const p2 = (n: number) => String(n).padStart(2, "0");
  const probe = new Date(`${yyyy}-${p2(mm)}-${p2(dd)}T12:00:00Z`);
  const off = laUtcOffsetHours(probe);
  const sign = off >= 0 ? "+" : "-";
  return new Date(`${yyyy}-${p2(mm)}-${p2(dd)}T${p2(hh)}:${p2(min)}:00${sign}${p2(Math.abs(off))}:00`).toISOString();
}

/** LAFD incident-type text -> capture code (or the original text, which scoring drops). */
export function mapLafdType(text: string): string {
  const s = text.toLowerCase();
  const greater = s.includes("greater alarm");
  if (s.includes("structure fire") || s.includes("building fire")) {
    if (s.includes("commercial")) return greater ? "WCF" : "CF";
    if (s.includes("residential")) return greater ? "WRF" : "RF";
    return greater ? "WSF" : "SF";
  }
  if (s.includes("commercial fire")) return greater ? "WCF" : "CF";
  if (s.includes("residential fire")) return greater ? "WRF" : "RF";
  return text;
}

export function parseLafdRss(xml: string): RawIncident[] {
  const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map((m) => m[1]);
  const out: RawIncident[] = [];

  for (const raw of items) {
    const title = stripTags(decodeEntities(raw.match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? ""));
    const desc = decodeEntities(raw.match(/<description>([\s\S]*?)<\/description>/)?.[1] ?? "");
    const parts = desc.split(";").map((p) => stripTags(p));

    const id = (desc.match(/INC#(\d+)/i)?.[1] ?? title.match(/INC#(\d+)/i)?.[1] ?? "").trim();
    const typeText = parts[0] || title.replace(/\s*\d{1,2}\/\d{1,2}\/\d{4}.*$/, "").trim();

    const timeIdx = parts.findIndex((p) => /^\d{1,2}:\d{2}\s*(AM|PM)$/i.test(p));
    const time = timeIdx >= 0 ? parts[timeIdx] : "";
    const addressRaw = timeIdx >= 0 ? (parts[timeIdx + 1] ?? "") : "";

    const mapIdx = parts.findIndex((p) => /^MAP\b/i.test(p));
    const cityRaw = mapIdx >= 0 ? (parts[mapIdx + 1] ?? "") : "";

    const unitsField = parts.find((p) => /^([A-Za-z]{1,3}\d+)(\s+[A-Za-z]{1,3}\d+)+$/.test(p)) ?? "";
    const units = unitsField ? unitsField.split(/\s+/).map((u) => ({ id: u, status: null })) : [];

    const dateM = title.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
    const receivedAt = dateM ? buildIso(Number(dateM[1]), Number(dateM[2]), Number(dateM[3]), time) : "";

    out.push({
      id,
      type: mapLafdType(typeText),
      address: addressRaw.length ? addressRaw : null,
      city: cityRaw.length ? cityRaw : null,
      lat: null,
      lon: null,
      receivedAt,
      closedAt: null,
      units,
    });
  }
  return out;
}

const FEED_URL = "https://lafd.org/alerts-rss.xml";

/** Fetch + parse the live LAFD feed. Same contract as pulsepoint fetchAgencyIncidents. */
export async function fetchLafdIncidents(
  opts: { fetchImpl?: typeof fetch } = {},
): Promise<RawIncident[]> {
  const doFetch = opts.fetchImpl ?? fetch;
  const res = await doFetch(FEED_URL, { headers: { "Accept": "application/rss+xml, application/xml" } });
  if (!res.ok) throw new Error(`lafd rss: HTTP ${res.status}`);
  return parseLafdRss(await res.text());
}
