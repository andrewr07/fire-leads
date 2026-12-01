// Pure access + spend gating for the trace function. Order matters:
// authorization first (strangers never spend credits), then cache (cached
// lookups are free and need no token), then token presence, then daily cap.

export function checkAccess(userId: string | null, allowed: string[]): boolean {
  return userId !== null && allowed.includes(userId);
}

/** true = allowed. Blocks once today's uncached count has reached the cap. */
export function checkCap(tracedTodayCount: number, cap: number): boolean {
  return tracedTodayCount < cap;
}

export type TraceDecision = { allow: true } | { deny: "unauthorized" | "cap" | "no_token" };

export function decideTrace(opts: {
  userId: string | null;
  allowed: string[];
  cached: boolean;
  hasToken: boolean;
  tracedTodayCount: number;
  cap: number;
  publicAccess?: boolean; // config.trace_public: when true, skip the allowlist (demo mode)
}): TraceDecision {
  // publicAccess opens trace to anyone (for a public/no-login demo). The daily cap
  // still bounds the spend and the token must still be present — only the allowlist
  // is bypassed.
  if (!opts.publicAccess && !checkAccess(opts.userId, opts.allowed)) return { deny: "unauthorized" };
  if (opts.cached) return { allow: true }; // free, works without token or headroom
  if (!opts.hasToken) return { deny: "no_token" };
  if (!checkCap(opts.tracedTodayCount, opts.cap)) return { deny: "cap" };
  return { allow: true };
}
