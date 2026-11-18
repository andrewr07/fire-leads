// THROWAWAY SPIKE: which request shapes get past the WAF server-side?
const URL_ = "https://api.pulsepoint.org/v1/webapp?resource=incidents&agencyid=LAFDC";
const variants: [string, HeadersInit][] = [
  ["deno-default", {}],
  ["curl-ua", { "User-Agent": "curl/8.9.1" }],
  ["browser-ua+origin", {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
    "Origin": "https://web.pulsepoint.org",
    "Referer": "https://web.pulsepoint.org/",
    "Accept": "application/json",
  }],
  ["generic-client", { "User-Agent": "fire-leads-poller/0.1", "Accept": "application/json" }],
];
for (const [name, headers] of variants) {
  try {
    const r = await fetch(URL_, { headers });
    const t = await r.text();
    const waf = r.headers.get("x-amzn-waf-action") ?? "";
    console.log(`${name}: HTTP ${r.status} waf=${waf} len=${t.length} head=${t.slice(0, 60).replaceAll("\n", " ")}`);
  } catch (e) {
    console.log(`${name}: ERROR ${(e as Error).message}`);
  }
  await new Promise((r) => setTimeout(r, 800));
}
