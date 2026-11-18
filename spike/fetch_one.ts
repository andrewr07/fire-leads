// THROWAWAY SPIKE (Task 0): prove programmatic PulsePoint fetch + decode.
// Usage: deno run -A spike/fetch_one.ts [agencyId] [--raw]
import { createDecipheriv, createHash } from "node:crypto";

const PASSWORD = "tombrady5rings"; // verified current: web bundle rebuilds this same string obfuscated
const INCIDENTS = "https://api.pulsepoint.org/v1/webapp?resource=incidents&agencyid=";

export function decodePayload(data: { ct: string; iv: string; s: string }): unknown {
  const cipherText = Buffer.from(data.ct, "base64");
  const iv = Buffer.from(data.iv, "hex");
  const salt = Buffer.from(data.s, "hex");
  // OpenSSL EVP_BytesToKey (MD5) to derive a 32-byte key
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
  // plaintext is a JSON-encoded string that itself contains JSON (web app double-parses)
  return JSON.parse(JSON.parse(out.toString("utf8")));
}

if (import.meta.main) {
  const agency = Deno.args.find((a) => !a.startsWith("--")) ?? "EMS1384";
  const res = await fetch(INCIDENTS + agency, {
    headers: { "User-Agent": "Mozilla/5.0 (spike test)" },
  });
  console.log("HTTP", res.status);
  const body = await res.json();
  const decoded = decodePayload(body) as {
    incidents: { active?: unknown[]; recent?: unknown[] };
  };
  if (Deno.args.includes("--raw")) {
    console.log(JSON.stringify(decoded, null, 2));
  } else {
    const act = decoded.incidents?.active ?? [];
    const rec = decoded.incidents?.recent ?? [];
    console.log(`active: ${act.length}, recent: ${rec.length}`);
    for (const i of [...act, ...rec].slice(0, 6) as Record<string, unknown>[]) {
      console.log(
        [i.ID, i.AgencyID, i.PulsePointIncidentCallType, i.FullDisplayAddress,
         i.CallReceivedDateTime, `units=${(i.Unit as unknown[] | undefined)?.length ?? 0}`].join(" | "),
      );
    }
  }
}
