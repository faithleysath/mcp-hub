import assert from "node:assert/strict";
import { catalog } from "../catalog/index.ts";
const base = process.env.SMOKE_BASE ?? "https://mcp.isok.dev";
export async function smoke() {
  const key = process.env.SMOKE_API_KEY;
  assert.ok(key, "SMOKE_API_KEY is required");
  assert.deepEqual(await (await fetch(base + "/health")).json(), { ok: true });
  for (const entry of [null, ...catalog]) {
    const path = entry ? "/mcp/" + entry.slug : "/mcp";
    const post = (
      method: string,
      auth: boolean,
      modern = false,
    ): Promise<Response> =>
      fetch(base + path, {
        method: "POST",
        redirect: "error",
        headers: {
          "Content-Type": "application/json",
          ...(auth ? { Authorization: "Bearer " + key } : {}),
          ...(modern
            ? { "Mcp-Method": method, "MCP-Protocol-Version": "2026-07-28" }
            : {}),
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method,
          params: modern
            ? {
                _meta: {
                  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                  "io.modelcontextprotocol/clientCapabilities": {},
                },
              }
            : { protocolVersion: "2025-11-25" },
        }),
      });
    const anonymous = await post("tools/list", false);
    assert.equal(anonymous.status, 401);
    assert.equal(
      anonymous.headers.get("WWW-Authenticate"),
      'Bearer resource_metadata="https://mcp.isok.dev/.well-known/oauth-protected-resource' +
        path +
        '", scope="mcp:use"',
    );
    const init = await post("initialize", true);
    assert.equal(init.status, 200, path);
    assert.equal(
      ((await init.json()) as any).result.protocolVersion,
      "2025-11-25",
    );
    const expected = entry
      ? entry.tools.map((t) => t.name)
      : ["search_tools", "run_code"];
    for (const modern of [true, false]) {
      const res = await post("tools/list", true, modern);
      assert.equal(res.status, 200, path);
      const { result } = (await res.json()) as any;
      if (modern) assert.equal(result.cacheScope, "private");
      assert.deepEqual(
        result.tools.map((t: { name: string }) => t.name).sort(),
        expected.sort(),
      );
    }
  }
}
if (import.meta.main) await smoke();
