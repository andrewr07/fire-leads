// `scan` edge function — scanner+AI ingest for Winnebago County fire dispatch.
// Cron-invoked (like `poll`). Polls Broadcastify Calls for recent Fire Dispatch
// calls, transcribes each (Whisper), extracts a dispatch, and upserts fire leads
// into the SAME incidents table the console reads.
//
// SAFE-BY-DEFAULT DORMANT: returns 503 and does nothing unless BOTH
// BROADCASTIFY_CALLS_API_KEY and OPENAI_API_KEY are set. Enabling is a secret
// change, not a code change.
//
// Two integration points are built to the documented APIs but UNVERIFIED until a
// key exists (same situation Tracerfy was in) — CONFIRM on first live run:
//   (A) Broadcastify Calls list endpoint + field names.
//   (B) OpenAI Whisper transcription request.

import { createClient, type SupabaseClient } from "jsr:@supabase/supabase-js@2";
import type { Config } from "../poll/config.ts";
import {
  type Call,
  type CallsClient,
  runScannerIngest,
  type Transcriber,
} from "../poll/scanner_ingest.ts";
import type { ExistingIncident, IncidentRow, RunRecord, Store } from "../poll/poll_core.ts";

const AGENCY_ID = "WINNEBAGO_FIRE";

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
    loadAgencies: () => Promise.resolve([]),
    async getExisting(id: string): Promise<ExistingIncident | null> {
      const { data, error } = await sb.from("incidents")
        .select("call_type,type_history,first_seen_at,closed_at").eq("pulsepoint_id", id).maybeSingle();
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
      const { error } = await sb.from("incidents").upsert(row, { onConflict: "pulsepoint_id" });
      if (error) throw error;
    },
    async recordRun(run: RunRecord) {
      const { error } = await sb.from("poll_runs").insert({
        agency_id: run.agencyId, ok: run.ok, incident_count: run.incidentCount, error: run.error ?? null,
      });
      if (error) throw error;
    },
  };
}

// (A) Broadcastify Calls — list recent calls for the configured group since a cursor.
function makeCallsClient(apiKey: string, groupId: string): CallsClient {
  return {
    async listNewCalls(sinceId) {
      // CONFIRM endpoint/params/fields against the Broadcastify Calls Client API docs.
      const url = new URL("https://api.broadcastify.com/calls/v1/calls");
      url.searchParams.set("group", groupId);
      if (sinceId) url.searchParams.set("after", sinceId);
      const res = await fetch(url, { headers: { "Authorization": `Bearer ${apiKey}` } });
      if (!res.ok) throw new Error(`broadcastify calls HTTP ${res.status}`);
      const body = await res.json() as { calls?: Array<Record<string, unknown>> };
      const calls: Call[] = (body.calls ?? []).map((c) => ({
        id: String(c.id ?? c.callId ?? c.filename),
        timestamp: new Date(Number(c.start ?? c.ts ?? c.timestamp) * 1000 || String(c.start)).toISOString(),
        audioUrl: String(c.audioUrl ?? c.url ?? c.enc),
        channelLabel: c.display ? String(c.display) : undefined,
      }));
      const cursor = calls.length ? calls[calls.length - 1].id : sinceId;
      return { calls, cursor };
    },
  };
}

// (B) OpenAI Whisper — download the call audio and transcribe it.
function makeTranscriber(openaiKey: string): Transcriber {
  return {
    async transcribe(call) {
      const audio = await fetch(call.audioUrl);
      if (!audio.ok) throw new Error(`audio HTTP ${audio.status}`);
      const form = new FormData();
      form.append("file", await audio.blob(), `${call.id}.m4a`);
      form.append("model", "whisper-1");
      form.append("prompt", "Fire department dispatch: apparatus, incident type, street address, cross streets.");
      const res = await fetch("https://api.openai.com/v1/audio/transcriptions", {
        method: "POST",
        headers: { "Authorization": `Bearer ${openaiKey}` },
        body: form,
      });
      if (!res.ok) throw new Error(`whisper HTTP ${res.status}`);
      return ((await res.json()) as { text?: string }).text ?? "";
    },
  };
}

Deno.serve(async () => {
  const callsKey = Deno.env.get("BROADCASTIFY_CALLS_API_KEY") ?? "";
  const openaiKey = Deno.env.get("OPENAI_API_KEY") ?? "";
  if (!callsKey || !openaiKey) {
    return Response.json(
      { ok: false, dormant: true, reason: "scanner dormant — set BROADCASTIFY_CALLS_API_KEY and OPENAI_API_KEY" },
      { status: 503 },
    );
  }

  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });

  const groupId = Deno.env.get("BROADCASTIFY_FIRE_GROUP") ?? "";
  const { data: cur } = await sb.from("config").select("value").eq("key", "scanner_cursor").maybeSingle();
  const sinceId = (cur?.value ?? null) as string | null;
  const { data: cityRow } = await sb.from("config").select("value").eq("key", "scanner_default_city").maybeSingle();

  const result = await runScannerIngest({
    calls: makeCallsClient(callsKey, groupId),
    transcriber: makeTranscriber(openaiKey),
    store: makeStore(sb),
    now: () => new Date(),
    sinceId,
    agencyId: AGENCY_ID,
    defaultCity: (cityRow?.value as string) ?? "Rockford",
  });

  if (result.cursor && result.cursor !== sinceId) {
    await sb.from("config").upsert({ key: "scanner_cursor", value: result.cursor }, { onConflict: "key" });
  }
  return Response.json(result);
});
