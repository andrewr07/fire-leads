// Live end-to-end validation: fetch the real LAFD feed -> parse -> score -> rank.
// Usage: deno run -A scripts/demo_live.ts
import { fetchLafdIncidents } from "../supabase/functions/poll/lafd_rss.ts";
import { severityLabel, toScored } from "../supabase/functions/poll/scoring.ts";
import { DEFAULT_CONFIG } from "../supabase/functions/poll/config.ts";

const raws = await fetchLafdIncidents();
console.log(`fetched ${raws.length} live LAFD incidents\n`);

const scored = raws.map((r) => toScored(r, DEFAULT_CONFIG));
const leads = scored.filter((s) => s !== null).sort((a, b) => b!.score - a!.score);

console.log(`captured ${leads.length} fire leads (rest dropped as non-capture):\n`);
for (const l of leads) {
  console.log(
    `[${severityLabel(l!.score, DEFAULT_CONFIG).padEnd(4)} ${String(l!.score).padStart(3)}] ` +
      `${l!.type.padEnd(4)} ${(l!.address ?? "(no addr)").padEnd(28)} ` +
      `${l!.unitCount} units  traceable=${l!.traceable}  ${l!.city ?? ""}`,
  );
}

console.log("\n--- all incident types seen in the live feed ---");
const types = new Map<string, number>();
for (const r of raws) types.set(r.type, (types.get(r.type) ?? 0) + 1);
for (const [t, n] of [...types].sort((a, b) => b[1] - a[1])) console.log(`  ${n}x  ${t}`);
