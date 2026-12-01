import { assert, assertEquals } from "jsr:@std/assert@1";
import { checkAccess, checkCap, decideTrace } from "./gate.ts";

Deno.test("checkAccess allows only allowlisted user ids", () => {
  assertEquals(checkAccess("owner-123", ["owner-123"]), true);
  assertEquals(checkAccess("stranger", ["owner-123"]), false);
  assertEquals(checkAccess(null, ["owner-123"]), false);
  assertEquals(checkAccess("anyone", []), false);
});

Deno.test("checkCap allows below the cap and blocks at it", () => {
  assertEquals(checkCap(49, 50), true);
  assertEquals(checkCap(50, 50), false); // the 51st uncached lookup is blocked
});

Deno.test("unlisted user is rejected before anything else", () => {
  const d = decideTrace({
    userId: "stranger",
    allowed: ["owner-123"],
    cached: false,
    hasToken: true,
    tracedTodayCount: 0,
    cap: 50,
  });
  assertEquals(d, { deny: "unauthorized" });
});

Deno.test("daily cap blocks the 51st uncached lookup", () => {
  const base = { userId: "owner-123", allowed: ["owner-123"], cached: false, hasToken: true, cap: 50 };
  assertEquals(decideTrace({ ...base, tracedTodayCount: 49 }), { allow: true });
  assertEquals(decideTrace({ ...base, tracedTodayCount: 50 }), { deny: "cap" });
});

Deno.test("missing token blocks an uncached lookup", () => {
  const d = decideTrace({
    userId: "owner-123",
    allowed: ["owner-123"],
    cached: false,
    hasToken: false,
    tracedTodayCount: 0,
    cap: 50,
  });
  assertEquals(d, { deny: "no_token" });
});

Deno.test("cached lookup bypasses token and cap", () => {
  const d = decideTrace({
    userId: "owner-123",
    allowed: ["owner-123"],
    cached: true,
    hasToken: false,
    tracedTodayCount: 999,
    cap: 50,
  });
  assertEquals(d, { allow: true });
});

Deno.test("publicAccess bypasses the allowlist but keeps token + cap guards", () => {
  const base = { userId: null, allowed: [], cached: false, hasToken: true, cap: 50, publicAccess: true };
  assertEquals(decideTrace({ ...base, tracedTodayCount: 0 }), { allow: true }); // anon allowed
  assertEquals(decideTrace({ ...base, tracedTodayCount: 50 }), { deny: "cap" }); // still capped
  assertEquals(decideTrace({ ...base, hasToken: false, tracedTodayCount: 0 }), { deny: "no_token" }); // still needs token
});

Deno.test("cached lookup still requires an authorized user", () => {
  const d = decideTrace({
    userId: "stranger",
    allowed: ["owner-123"],
    cached: true,
    hasToken: true,
    tracedTodayCount: 0,
    cap: 50,
  });
  assert("deny" in d && d.deny === "unauthorized");
});
