// `trace` edge function — Tracerfy skip-trace, cached, auth-gated, capped.
//
// verify_jwt stays ON (platform). Additional hardening here (design doc Security + R9):
//   - 401 unless the caller's user id is in config.trace_allowed_user_ids
//   - cached lookups (owners table) are returned FREE — no token, no cap use
//   - 503 "trace unavailable — token not configured" when TRACERFY_TOKEN is absent
//   - 429 "daily trace cap reached" past trace_daily_cap uncached lookups (LA day)
//
// The Tracerfy HTTP call is isolated in traceProvider(): swap providers behind
// this one function (design doc). Its exact endpoint/field mapping is carried
// over from v1 — CONFIRM against the v1 `trace` source / Tracerfy docs before
// enabling (set TRACERFY_TOKEN). Until then this function runs dormant.

import { createClient, type SupabaseClient } from "jsr:@supabase/supabase-js@2";
import { decideTrace } from "./gate.ts";

type TraceConfig = { traceDailyCap: number; traceAllowedUserIds: string[]; tracePublic: boolean };

type Addr = { num: string; street: string; unit?: string; city: string; state: string; zip: string };
type OwnerResult = Record<string, unknown> & { name?: string | null; phones?: unknown[] };

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: CORS });

export function addressKey(a: Addr): string {
  return [a.num, a.street, a.unit ?? "", a.city, a.state, a.zip]
    .map((s) => s.trim().toUpperCase())
    .join("|");
}

async function loadTraceConfig(sb: SupabaseClient): Promise<TraceConfig> {
  const { data, error } = await sb.from("config").select("key,value").in(
    "key",
    ["trace_daily_cap", "trace_allowed_user_ids", "trace_public"],
  );
  if (error) throw error;
  const byKey = new Map((data ?? []).map((r) => [r.key as string, r.value]));
  return {
    traceDailyCap: Number(byKey.get("trace_daily_cap")),
    traceAllowedUserIds: (byKey.get("trace_allowed_user_ids") ?? []) as string[],
    tracePublic: Boolean(byKey.get("trace_public") ?? false),
  };
}

function laDayRangeUtc(now: Date): { startUtc: string } {
  // Midnight LA today, expressed in UTC — count owners traced_at >= this.
  const ymd = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
  // LA is UTC-8 (PST) / UTC-7 (PDT). Derive offset from the formatted zone name.
  const offsetHours = laUtcOffsetHours(now);
  const startUtc = new Date(`${ymd}T00:00:00.000${offsetString(offsetHours)}`).toISOString();
  return { startUtc };
}

function laUtcOffsetHours(now: Date): number {
  const dtf = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", timeZoneName: "shortOffset" });
  const part = dtf.formatToParts(now).find((p) => p.type === "timeZoneName")?.value ?? "GMT-8";
  const m = part.match(/GMT([+-]\d{1,2})/);
  return m ? Number(m[1]) : -8;
}

function offsetString(hours: number): string {
  const sign = hours >= 0 ? "+" : "-";
  const abs = Math.abs(hours).toString().padStart(2, "0");
  return `${sign}${abs}:00`;
}

type NormalizedOwner = { name: string | null; phone: string | null; dnc: boolean; litigator: boolean; hit: boolean };

/** Isolated provider call (Tracerfy Instant Trace Lookup). Swap vendors here. */
async function traceProvider(addr: Addr, token: string): Promise<OwnerResult> {
  const address = [addr.num, addr.street, addr.unit].filter((s) => s && s.trim()).join(" ").trim();
  const res = await fetch("https://tracerfy.com/v1/api/trace/lookup/", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${token}`,
      "Content-Type": "application/json",
      "User-Agent": "fire-leads/1.0", // Tracerfy blocks default agents (Cloudflare 1010)
    },
    body: JSON.stringify({ address, city: addr.city, state: addr.state, zip: addr.zip }),
  });
  if (!res.ok) throw new Error(`tracerfy HTTP ${res.status}`);
  return await res.json() as OwnerResult;
}

/** Tracerfy response -> flat owner fields the console + cache use. */
function normalizeOwner(raw: OwnerResult): NormalizedOwner {
  const r = raw as Record<string, unknown>;
  const persons = Array.isArray(r.persons) ? (r.persons as Record<string, unknown>[]) : [];
  const p = (persons[0] ?? {}) as Record<string, unknown>;
  const phones = Array.isArray(p.phones) ? (p.phones as Record<string, unknown>[]) : [];
  return {
    name: (p.full_name as string) ?? null,
    phone: (phones[0]?.number as string) ?? null,
    dnc: phones.some((ph) => Boolean(ph?.dnc)),
    litigator: Boolean(p.litigator),
    hit: Boolean(r.hit) || persons.length > 0,
  };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "method not allowed" }, 405);

  const authHeader = req.headers.get("Authorization") ?? "";
  const userClient = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_ANON_KEY")!,
    { global: { headers: { Authorization: authHeader } }, auth: { persistSession: false } },
  );
  const { data: userData } = await userClient.auth.getUser();
  const userId = userData.user?.id ?? null;

  const service = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    { auth: { persistSession: false } },
  );

  const cfg = await loadTraceConfig(service);
  const token = Deno.env.get("TRACERFY_TOKEN") ?? "";
  const hasToken = token.length > 0;

  const body = await req.json().catch(() => ({})) as { addresses?: Addr[]; force?: boolean } & Partial<Addr>;
  const addresses: Addr[] = body.addresses ?? (body.num ? [body as Addr] : []);
  if (addresses.length === 0) return json({ error: "no address provided" }, 400);
  if (addresses.length > 25) return json({ error: "max 25 addresses" }, 400);

  const { startUtc } = laDayRangeUtc(new Date());
  const { count: tracedToday } = await service
    .from("owners")
    .select("address_key", { count: "exact", head: true })
    .gte("traced_at", startUtc);
  let tracedTodayCount = tracedToday ?? 0;

  const results: Record<string, unknown>[] = [];
  for (const addr of addresses) {
    const key = addressKey(addr);
    const { data: cachedRow } = await service.from("owners").select("*").eq("address_key", key).maybeSingle();
    const cached = !!cachedRow && !body.force;

    const decision = decideTrace({
      userId,
      allowed: cfg.traceAllowedUserIds,
      cached,
      hasToken,
      tracedTodayCount,
      cap: cfg.traceDailyCap,
      publicAccess: cfg.tracePublic,
    });

    if ("deny" in decision) {
      if (decision.deny === "unauthorized") return json({ error: "unauthorized" }, 401);
      if (decision.deny === "no_token") return json({ error: "trace unavailable — token not configured" }, 503);
      return json({ error: "daily trace cap reached" }, 429);
    }

    if (cached) {
      results.push({ cached: true, hit: true, ...cachedRow });
      continue;
    }

    const owner = await traceProvider(addr, token);
    tracedTodayCount++;
    const n = normalizeOwner(owner);
    await service.from("owners").upsert(
      {
        address_key: key,
        match_address: `${addr.num} ${addr.street}`.trim().toUpperCase(),
        name: n.name,
        phone: n.phone,
        dnc: n.dnc,
        litigator: n.litigator,
        payload: owner,
        traced_at: new Date().toISOString(),
      },
      { onConflict: "address_key" },
    );
    results.push({ cached: false, hit: n.hit, name: n.name, phone: n.phone, dnc: n.dnc, litigator: n.litigator });
  }

  return json(addresses.length === 1 ? results[0] : { results });
});
