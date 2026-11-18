// THROWAWAY SPIKE: list PulsePoint agencies matching a search term.
// Usage: deno run -A spike/agencies.ts "Los Angeles"
import { decodePayload } from "./fetch_one.ts";

const term = Deno.args[0] ?? "Los Angeles";
const res = await fetch("https://api.pulsepoint.org/v1/webapp?resource=agencies", {
  headers: { "User-Agent": "Mozilla/5.0 (spike test)" },
});
console.log("HTTP", res.status);
const decoded = decodePayload(await res.json()) as Record<string, unknown>;
const list = (decoded.agencies ?? decoded) as Record<string, unknown>[];
if (!Array.isArray(list)) {
  console.log("keys:", Object.keys(decoded));
  Deno.exit(0);
}
console.log("total agencies:", list.length);
console.log("sample keys:", Object.keys(list[0] ?? {}).join(","));
for (const a of list) {
  const hay = JSON.stringify(a).toLowerCase();
  if (hay.includes(term.toLowerCase())) {
    console.log(JSON.stringify(a));
  }
}
