import assert from "node:assert/strict";
import { catalog, endpoint } from "../catalog/index.ts";
const base = process.env.SMOKE_BASE ?? "https://mcp.isok.dev";
const health = await fetch(base + "/health");
assert.equal(health.status, 200);
assert.equal(((await health.json()) as { ok: boolean }).ok, true);
for (const entry of catalog) {
  for (const method of ["initialize", "tools/list"]) {
    const r = await fetch(base + new URL(endpoint(entry)).pathname, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method,
        params:
          method === "initialize"
            ? {
                protocolVersion: "2025-06-18",
                capabilities: {},
                clientInfo: { name: "smoke", version: "1" },
              }
            : {},
      }),
    });
    assert.equal(r.status, 200);
    const { result } = (await r.json()) as {
      result: {
        serverInfo: { name: string };
        tools: { name: string }[];
        protocolVersion: string;
      };
    };
    if (method === "initialize") {
      assert.ok(result.protocolVersion);
      if (entry.kind === "service")
        assert.equal(result.serverInfo.name, entry.service);
    } else
      assert.deepEqual(
        result.tools.map((t) => t.name).sort(),
        entry.tools.map((t) => t.name).sort(),
      );
    console.log(entry.slug, method, "OK");
  }
}
