// `poll` edge function — invoked by pg_cron with the service role every 15 min.
//
// Data source: LAFD's official public RSS incident feed (lafd.org/alerts-rss.xml)
// via lafd_rss.ts — license-clean, no key, no bot-block. Collection runs by
// default; set COLLECTION_ENABLED="false" as an ops kill switch to pause it.
// (The pulsepoint.ts module remains in the repo as an alternate seam but is unused.)

import { createClient, type SupabaseClient } from "jsr:@supabase/supabase-js@2";
import type { Config } from "./config.ts";
import type { RawIncident } from "./pulsepoint.ts";
import { fetchLafdIncidents } from "./lafd_rss.ts";
import { fetchSeattleIncidents } from "./seattle_fire.ts";
import {
  type ExistingIncident,
  type IncidentRow,
  runPoll,
  type RunRecord,
  type Store,
} from "./poll_core.ts";

// Feed registry: each enabled agency (from the DB) routes to its adapter. Both
// emit RawIncident[] into the same scoring/upsert path. An enabled agency with no
// adapter here yields nothing (scanner agencies are DB-disabled, so untouched).
// `windowHours` is an optional backfill knob (Seattle SODA supports a time window);
// cron omits it (default 24h), an ops call may pass a larger window to backfill.
function feeds(windowHours?: number): Record<string, () => Promise<RawIncident[]>> {
  return {
    LAFD: () => fetchLafdIncidents(),
    SEATTLE_FIRE: () => fetchSeattleIncidents(windowHours ? { windowHours } : {}),
  };
}

function makeStore(sb: SupabaseClient): Store {
  return {
    async loadConfig(): Promise<Config> {
      const { data, error } = await sb.from("config").select("key,value");
      if (error) throw error;
      const byKey = new Map((data ?? []).map((r) => [r.key as string, r.value]));
      return {
        captureTier1: byKey.get("capture_tier1") as string[],
        captureTier2: byKey.get("capture_tier2") as string[],
        scoreWeights: byKey.get("score_weights") as Config["scoreWeights"],
        thresholds: byKey.get("thresholds") as Config["thresholds"],
        traceDailyCap: Number(byKey.get("trace_daily_cap")),
        traceAllowedUserIds: (byKey.get("trace_allowed_user_ids") ?? []) as string[],
      };
    },
    async loadAgencies() {
      const { data, error } = await sb.from("agencies").select("id").eq("enabled", true);
      if (error) throw error;
      return (data ?? []).map((r) => ({ id: r.id as string }));
    },
    async getExisting(pulsepointId: string): Promise<ExistingIncident | null> {
      const { data, error } = await sb
        .from("incidents")
        .select("call_type,type_history,first_seen_at,closed_at")
        .eq("pulsepoint_id", pulsepointId)
        .maybeSingle();
      if (error) throw error;
      if (!data) return null;
      return {
        call_type: data.call_type as string,
        type_history: (data.type_history ?? []) as string[],
        first_seen_at: data.first_seen_at as string,
        closed_at: (data.closed_at ?? null) as string | null,
      };
    },
    async upsertIncident(row: IncidentRow) {
      // first_seen_at omitted from `row` -> kept on conflict (immutable).
      const { error } = await sb.from("incidents").upsert(row, { onConflict: "pulsepoint_id" });
      if (error) throw error;
    },
    async recordRun(run: RunRecord) {
      const { error } = await sb.from("poll_runs").insert({
        agency_id: run.agencyId,
        ok: run.ok,
        incident_count: run.incidentCount,
        error: run.error ?? null,
      });
      if (error) throw error;
    },
  };
}

Deno.serve(async (req) => {
  if (Deno.env.get("COLLECTION_ENABLED") === "false") {
    return Response.json({ ok: false, disabled: true, reason: "collection paused (COLLECTION_ENABLED=false)" }, { status: 503 });
  }

  const sb = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    { auth: { persistSession: false } },
  );

  // Optional { "window_hours": N } backfill override (cron sends none -> 24h default).
  const body = await req.json().catch(() => ({})) as { window_hours?: number };
  const windowHours = Number(body.window_hours) > 0 ? Number(body.window_hours) : undefined;
  const FEEDS = feeds(windowHours);

  // Route each enabled agency to its feed adapter (LAFD, Seattle, ...).
  const result = await runPoll({
    fetchAgency: (agencyId) => (FEEDS[agencyId] ?? (() => Promise.resolve([] as RawIncident[])))(),
    store: makeStore(sb),
    now: () => new Date(),
  });

  const failures = result.perAgency.filter((p) => !p.ok).length;
  return Response.json(result, { status: failures === result.perAgency.length && failures > 0 ? 502 : 200 });
});
