// `scan` edge function — scanner+AI ingest for multi-market fire dispatch.
// Cron-invoked. For each configured county: discovers fire-dispatch groups,
// pulls recent calls, transcribes them, extracts structure fires, and upserts
// leads into the same incidents table the console reads.
//
// SAFE-BY-DEFAULT DORMANT: 503s and does nothing unless the Broadcastify creds and
// a transcription key are set.
//
// FILTER FUNNEL (coarse -> fine), per county:
//   1. Source  : only groups tagged Fire Dispatch (tagId 3) in the county (ctid).
//   2. Time    : only calls newer than that county's cursor (archives lag ~15 min).
//   3. Content : transcribe -> extractDispatch classifies the call; non-fire dropped.
//   4. Address : a lead must have a real street address (no freeway/placeholder).
//   5. Dedup   : many transmissions about one fire collapse to one incident.
// Each county has its OWN cursor; one county failing never moves another's cursor.
// Steps 3–5 live in scanner_ingest.ts / scanner_extract.ts / scoring.ts and are
// config-driven (the `config` table's capture lists + score weights).

import { createClient, type SupabaseClient } from "jsr:@supabase/supabase-js@2";
import type { Config } from "../poll/config.ts";
import { mintJwtNow } from "../poll/bcfy_jwt.ts";
import {
  type Call,
  type CallsClient,
  capRun,
  type CountyCfg,
  runScannerCounties,
  runScannerIngest,
  scanAuthorized,
  type Transcriber,
} from "../poll/scanner_ingest.ts";
import type { ExistingIncident, IncidentRow, RunRecord, Store } from "../poll/poll_core.ts";

// A single invocation transcribes at most this many calls PER COUNTY (sequential
// Whisper calls have a real time budget; counties themselves run concurrently). A
// backlog drains over successive runs because the cursor only advances to the last
// processed call. Kept modest so a busy multi-market run stays inside ~150s.
const MAX_CALLS_PER_RUN = Number(Deno.env.get("SCAN_MAX_CALLS_PER_RUN") ?? "30");

// Counties covered by the scanner. Each must (a) carry a Fire Dispatch (tagId 3)
// group on Broadcastify Calls and (b) have an agencies row (incidents FK) seeded
// disabled so the LAFD `poll` loop never touches it. ctids are Broadcastify county
// ids. `city` is the COVERAGE AREA (county + state), NOT a specific town: these
// feeds are county-wide and cover many municipalities, so stamping one city (e.g.
// "Youngstown" on a Mahoning Co. lead that's really in Sebring) is wrong. The real
// town would need to be extracted from the transcript — a future enhancement.
// Verified on Calls (tagId 3, Nov 2026): Winnebago 4 groups, DeKalb 2, Boone 1,
// Genesee/Flint 12, Lucas/Toledo 10, Mahoning/Youngstown 5. Flint/Toledo/Youngstown
// added under a Broadcastify-approved multi-market license. Ogle (661) and
// Stephenson (679) carry no Fire-Dispatch-tagged group on Calls — excluded.
const COUNTIES: CountyCfg[] = [
  // Rockford, IL market
  { ctid: "691", agencyId: "WINNEBAGO_FIRE", city: "Winnebago County, IL" },
  { ctid: "594", agencyId: "BOONE_FIRE", city: "Boone County, IL" },
  { ctid: "609", agencyId: "DEKALB_FIRE", city: "DeKalb County, IL" },
  // Additional approved metros
  { ctid: "1251", agencyId: "FLINT_FIRE", city: "Genesee County, MI" },
  { ctid: "2087", agencyId: "TOLEDO_FIRE", city: "Lucas County, OH" },
  { ctid: "2089", agencyId: "YOUNGSTOWN_FIRE", city: "Mahoning County, OH" },
];

const BCFY = "https://api.bcfy.io/calls/v1";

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

type BcfyCreds = { apiKey: string; keyId: string; appId: string };

// Broadcastify Calls consumer: Fire Dispatch groups in the county (filter 1) ->
// recent calls per group via archives (filter 2).
function makeBcfyCallsClient(creds: BcfyCreds, ctid: string, tagId: string): CallsClient {
  return {
    async listNewCalls(sinceId) {
      const jwt = await mintJwtNow(creds);
      const auth = { "Authorization": `Bearer ${jwt}` };

      // Filter 1 — groups tagged Fire Dispatch in this county.
      const gRes = await fetch(`${BCFY}/groups_ctid/${ctid}`, {
        method: "POST",
        headers: { ...auth, "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ tagId, secs_ago: "86400" }),
      });
      if (!gRes.ok) throw new Error(`bcfy groups_ctid HTTP ${gRes.status}`);
      const groups = (await gRes.json() as { groupId: string }[]) ?? [];

      // Filter 2 — recent calls only.
      const now = Math.floor(Date.now() / 1000);
      const sinceTs = sinceId ? Number(sinceId) : now - 1800; // first run: last 30 min
      const start = Math.max(sinceTs, now - 28800); // archives window cap is 8h
      const calls: Call[] = [];
      let maxTs = sinceTs;

      for (const g of groups) {
        const aRes = await fetch(`${BCFY}/group_archives/${g.groupId}/${start}/${now}`, { headers: auth });
        if (!aRes.ok) continue; // one group failing never stops the rest
        const body = await aRes.json() as { calls?: { groupId: string; ts: number; url: string }[] };
        for (const c of body.calls ?? []) {
          if (c.ts <= sinceTs) continue; // already processed in a prior run
          calls.push({ id: `${c.groupId}-${c.ts}`, timestamp: new Date(c.ts * 1000).toISOString(), audioUrl: c.url });
          if (c.ts > maxTs) maxTs = c.ts;
        }
      }
      calls.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
      return capRun(calls, String(maxTs), MAX_CALLS_PER_RUN); // bound one invocation; backlog drains over runs
    },
  };
}

// OpenAI Whisper transcription (default). For NVIDIA, set TRANSCRIBE_URL to the
// NVIDIA endpoint and TRANSCRIBE_MODEL accordingly; the request shape is the same
// OpenAI-compatible multipart /audio/transcriptions.
function makeTranscriber(key: string, url: string, model: string): Transcriber {
  return {
    async transcribe(call) {
      const audio = await fetch(call.audioUrl);
      if (!audio.ok) throw new Error(`audio HTTP ${audio.status}`);
      const form = new FormData();
      const name = call.audioUrl.endsWith(".m4a") ? `${call.id}.m4a` : `${call.id}.mp3`;
      form.append("file", await audio.blob(), name);
      form.append("model", model);
      form.append("prompt", "Fire department dispatch: apparatus, incident type, street address, cross streets.");
      const res = await fetch(url, { method: "POST", headers: { "Authorization": `Bearer ${key}` }, body: form });
      if (!res.ok) throw new Error(`transcribe HTTP ${res.status}`);
      return ((await res.json()) as { text?: string }).text ?? "";
    },
  };
}

Deno.serve(async (req) => {
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false },
  });

  // TRIGGER GATE (audit HIGH fix): scan spends money per call (Broadcastify
  // credits + Whisper), so it must not be publicly invocable. Require the shared
  // secret (config.scan_trigger_secret, service-role-only) as the x-scan-secret
  // header. Checked FIRST, before any paid work, and fails closed.
  const { data: secretRow } = await sb.from("config").select("value").eq("key", "scan_trigger_secret").maybeSingle();
  if (!scanAuthorized(req.headers.get("x-scan-secret"), (secretRow?.value ?? null) as string | null)) {
    return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }

  // Verified mapping (scan-check auto-detected): the 32-char API Key is the HMAC
  // secret, the short key id is the JWT kid, the app id is the iss.
  const creds: BcfyCreds = {
    apiKey: Deno.env.get("BROADCASTIFY_CALLS_SECRET") ?? "", // API Key (HMAC signing secret)
    keyId: Deno.env.get("BROADCASTIFY_CALLS_KEY") ?? "", // API Key ID (kid)
    appId: Deno.env.get("BROADCASTIFY_CALLS_ISSUER") ?? "", // Application ID (iss)
  };
  const transcribeKey = Deno.env.get("OPENAI_API_KEY") ?? "";
  if (!creds.apiKey || !creds.keyId || !creds.appId || !transcribeKey) {
    return Response.json(
      { ok: false, dormant: true, reason: "scanner dormant — set BROADCASTIFY_CALLS_KEY/SECRET/ISSUER and OPENAI_API_KEY" },
      { status: 503 },
    );
  }

  const tagId = Deno.env.get("BROADCASTIFY_FIRE_TAGID") ?? "3"; // Fire Dispatch
  const transcribeUrl = Deno.env.get("TRANSCRIBE_URL") ?? "https://api.openai.com/v1/audio/transcriptions";
  const transcribeModel = Deno.env.get("TRANSCRIBE_MODEL") ?? "whisper-1";

  const transcriber = makeTranscriber(transcribeKey, transcribeUrl, transcribeModel);
  const store = makeStore(sb);

  // Per-county cursors live in one config row: { "<ctid>": "<unix ts>" }.
  const { data: curRow } = await sb.from("config").select("value").eq("key", "scanner_cursors").maybeSingle();
  const cursors = (curRow?.value ?? {}) as Record<string, string | null>;

  const result = await runScannerCounties({
    counties: COUNTIES,
    cursors,
    runCounty: (c, sinceId) =>
      runScannerIngest({
        calls: makeBcfyCallsClient(creds, c.ctid, tagId),
        transcriber,
        store,
        now: () => new Date(),
        sinceId,
        agencyId: c.agencyId,
        defaultCity: c.city,
      }),
  });

  if (JSON.stringify(result.cursors) !== JSON.stringify(cursors)) {
    await sb.from("config").upsert({ key: "scanner_cursors", value: result.cursors }, { onConflict: "key" });
  }
  return Response.json(result);
});
