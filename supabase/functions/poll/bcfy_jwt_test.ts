import { assertEquals } from "jsr:@std/assert@1";
import { mintJwt } from "./bcfy_jwt.ts";

// Reproduces the exact sample from Broadcastify's API auth docs:
// API Key FbSINwWz..., kid 87d631b, app id d123adc123, iat/exp fixed.
Deno.test("mintJwt reproduces Broadcastify's documented sample JWT", async () => {
  const jwt = await mintJwt({
    apiKey: "FbSINwWz3z7Ht11BEGSkGbBE7ibh0AZb",
    keyId: "87d631b",
    appId: "d123adc123",
    iat: 1699693200,
    exp: 1699693260,
  });
  assertEquals(
    jwt,
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCIsImtpZCI6Ijg3ZDYzMWIifQ" +
      ".eyJpc3MiOiJkMTIzYWRjMTIzIiwiaWF0IjoxNjk5NjkzMjAwLCJleHAiOjE2OTk2OTMyNjB9" +
      ".jOPMn4dsoIrMh4faUBjZ_rMu6iIhOBmDNVeId8DWn6A",
  );
});
