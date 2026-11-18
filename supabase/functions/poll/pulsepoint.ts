// PulsePoint client — the ONLY module that knows the PulsePoint wire format.
// A format change is a one-file fix here (design doc, Reliability).
//
// Two stages:
//   1. decryptEnvelope(): AES-256-CBC decrypt of the API's encrypted payload
//      -> the raw PulsePoint JSON object. (Network-adjacent; proven in spike.)
//   2. decodePayload():  pure normalization of that raw object -> RawIncident[].
//      Fixture-tested; nothing else in the system sees PulsePoint field names.
//
// LIVE FETCH IS DORMANT: fetchAgencyIncidents() is the single pluggable seam.
// Its network path is gated on sanctioned PulsePoint access (owner decision,
// 2026-11-15 — no bot-detection circumvention). Everything downstream is built
// and tested against fixtures; wiring a permitted feed in is a one-function change.

import { createDecipheriv, createHash } from "node:crypto";
import { Buffer } from "node:buffer";

export type RawUnit = { id: string; status: string | null };

export type RawIncident = {
  id: string;
  type: string;
  address: string | null;
  city: string | null;
  lat: number | null;
  lon: number | null;
  receivedAt: string;
  closedAt: string | null;
  units: RawUnit[];
};

function str(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s.length > 0 ? s : null;
}

function num(v: unknown): number | null {
  const s = str(v);
  if (s === null) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function normalizeIncident(x: unknown): RawIncident {
  const i = (x ?? {}) as Record<string, unknown>;

  let address: string | null = null;
  let city: string | null = null;
  const full = str(i.FullDisplayAddress);
  if (full !== null) {
    const comma = full.lastIndexOf(",");
    if (comma >= 0) {
      address = str(full.slice(0, comma));
      city = str(full.slice(comma + 1));
    } else {
      address = full;
    }
  }

  const units: RawUnit[] = Array.isArray(i.Unit)
    ? (i.Unit as unknown[]).map((u) => {
      const ur = (u ?? {}) as Record<string, unknown>;
      return { id: str(ur.UnitID) ?? "", status: str(ur.PulsePointDispatchStatus) };
    })
    : [];

  return {
    id: str(i.ID) ?? "",
    type: str(i.PulsePointIncidentCallType) ?? "",
    address,
    city,
    lat: num(i.Latitude),
    lon: num(i.Longitude),
    receivedAt: str(i.CallReceivedDateTime) ?? "",
    closedAt: str(i.ClosedDateTime),
    units,
  };
}

/** Pure: raw decrypted PulsePoint object -> normalized incidents (active + recent). */
export function decodePayload(raw: unknown): RawIncident[] {
  const env = (raw ?? {}) as { incidents?: { active?: unknown[]; recent?: unknown[] } };
  const active = env.incidents?.active ?? [];
  const recent = env.incidents?.recent ?? [];
  return [...active, ...recent].map(normalizeIncident);
}

// --- Encryption envelope (network path, dormant) ---

const PASSWORD = "tombrady5rings"; // PulsePoint web-app key (spike-verified)

/** Decrypt PulsePoint's AES-256-CBC envelope (OpenSSL EVP_BytesToKey/MD5). */
export function decryptEnvelope(data: { ct: string; iv: string; s: string }): unknown {
  const cipherText = Buffer.from(data.ct, "base64");
  const iv = Buffer.from(data.iv, "hex");
  const salt = Buffer.from(data.s, "hex");
  let key = Buffer.alloc(0);
  let prev: Buffer | null = null;
  while (key.length < 32) {
    const h = createHash("md5");
    if (prev) h.update(prev);
    h.update(PASSWORD);
    h.update(salt);
    prev = h.digest();
    key = Buffer.concat([key, prev]);
  }
  const decipher = createDecipheriv("aes-256-cbc", key.subarray(0, 32), iv);
  const out = Buffer.concat([decipher.update(cipherText), decipher.final()]);
  return JSON.parse(JSON.parse(out.toString("utf8")));
}

const INCIDENTS_URL = "https://api.pulsepoint.org/v1/webapp?resource=incidents&agencyid=";

/**
 * Fetch + decrypt + normalize one agency's incidents (active + recent).
 *
 * DORMANT: requires sanctioned PulsePoint access. Until a permitted access
 * method is configured, production collection does not call this; it is kept
 * complete so wiring in an approved feed is a one-line change at the call site.
 */
export async function fetchAgencyIncidents(
  agencyId: string,
  opts: { fetchImpl?: typeof fetch; headers?: HeadersInit } = {},
): Promise<RawIncident[]> {
  const doFetch = opts.fetchImpl ?? fetch;
  const res = await doFetch(INCIDENTS_URL + encodeURIComponent(agencyId), {
    headers: opts.headers ?? { "Accept": "application/json" },
  });
  if (!res.ok) throw new Error(`pulsepoint ${agencyId}: HTTP ${res.status}`);
  const envelope = await res.json() as { ct: string; iv: string; s: string };
  return decodePayload(decryptEnvelope(envelope));
}
