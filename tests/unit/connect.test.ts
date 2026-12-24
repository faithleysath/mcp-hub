import { it, expect } from "vitest";
import { copyAddress } from "../../web/client/address";
it("copies only the service endpoint URL", () => {
  const url = "https://mcp.isok.dev/mcp/bilibili";
  expect(copyAddress(url)).toBe(url);
});
