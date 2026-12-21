import { it, expect } from "vitest";
import { copyAddress } from "../../web/client/address";
it("copies only the personal endpoint URL", () => {
  const url = "https://mcp.isok.dev/mcp/c/example";
  expect(copyAddress(url)).toBe(url);
});
