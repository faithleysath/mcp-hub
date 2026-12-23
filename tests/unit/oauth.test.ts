import { it, expect } from "vitest";
import { matches, validRedirect } from "../../gateway/oauth/clients";
import { s256 } from "../../shared/crypto";
import { metadata } from "../../gateway/oauth/metadata";
import { origin } from "../../gateway/account/identity";
it("uses S256 base64url without padding", async () => {
  expect(await s256("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe(
    "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
  );
});
it("only varies the port of a literal loopback", () => {
  for (const host of ["127.0.0.1", "[::1]"]) {
    const registered = ["http://" + host + "/cb?q=a"];
    expect(matches("http://" + host + ":9900/cb?q=a", registered)).toBe(true);
    expect(matches("http://" + host + ":9900/cb?q=b", registered)).toBe(false);
  }
  expect(matches("https://app.example:8080", ["https://app.example"])).toBe(
    false,
  );
  for (const uri of [
    "http://localhost",
    "http://127.1",
    "http://[::1].test",
    "http://127.0.0.1.example",
    "http://127.0.0.1@other.test",
    "http://127.0.0.1:65536",
    "http://2130706433",
    "http://127.0.0.1\\@bad",
    "https://a/#",
    "https://name@host",
    "https://a/?iss=test",
    "javascript:alert(0)",
  ])
    expect(validRedirect(uri), uri).toBe(false);
});
it("discovers resources by syntax alone", async () => {
  for (const path of [
    "/mcp",
    "/mcp/bilibili",
    "/mcp/oauth",
    "/mcp/oauth/bilibili",
    "/mcp/c/pf_abcdefghijkl",
  ]) {
    expect(
      await metadata("/.well-known/oauth-protected-resource" + path).json(),
    ).toMatchObject({
      resource: origin + path,
      authorization_servers: [origin],
      scopes_supported: ["mcp:use"],
    });
  }
  expect(
    metadata("/.well-known/oauth-protected-resource/mcp/c/no").status,
  ).toBe(404);
});
