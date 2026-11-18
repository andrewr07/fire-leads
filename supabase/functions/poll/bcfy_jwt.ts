// Broadcastify API auth: mint an HS256 JWT per their docs.
// Header {alg:HS256, typ:JWT, kid}, payload {iss, iat, exp[, sub, utk]},
// signature = HMAC-SHA256(apiKey, b64url(header) + "." + b64url(payload)).
// The API Key is the HMAC shared secret; kid = API Key ID; iss = Application ID.

function b64url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function b64urlStr(s: string): string {
  return b64url(new TextEncoder().encode(s));
}

export type JwtOpts = {
  apiKey: string; // HMAC signing secret (Broadcastify "API Key")
  keyId: string; // header kid (Broadcastify "API Key ID")
  appId: string; // payload iss (Broadcastify "Application ID")
  iat: number;
  exp: number;
  sub?: number; // authenticated-user id (optional)
  utk?: string; // authenticated-user token (optional)
};

export async function mintJwt(opts: JwtOpts): Promise<string> {
  const header = { alg: "HS256", typ: "JWT", kid: opts.keyId };
  const payload: Record<string, unknown> = { iss: opts.appId, iat: opts.iat, exp: opts.exp };
  if (opts.sub !== undefined) payload.sub = opts.sub;
  if (opts.utk !== undefined) payload.utk = opts.utk;

  const signingInput = b64urlStr(JSON.stringify(header)) + "." + b64urlStr(JSON.stringify(payload));
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(opts.apiKey),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(signingInput)));
  return signingInput + "." + b64url(sig);
}

/** Mint a short-lived (≤1h) token valid now, per the docs' recommendation. */
export function mintJwtNow(creds: { apiKey: string; keyId: string; appId: string }, ttlSec = 3600): Promise<string> {
  const iat = Math.floor(Date.now() / 1000);
  return mintJwt({ ...creds, iat, exp: iat + Math.min(ttlSec, 3600) });
}
