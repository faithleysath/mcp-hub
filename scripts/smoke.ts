import assert from "node:assert/strict";
import { catalog, endpoint } from "../catalog/index.ts";
const base = process.env.SMOKE_BASE ?? "https://mcp.isok.dev";
for (const path of [
  "/",
  "/servers",
  "/account",
  ...catalog.map((e) => "/servers/" + e.slug),
  "/admin",
]) {
  const res = await fetch(base + path, { redirect: "manual" });
  if (path === "/admin" && res.status === 302) {
    // Access intercepts anonymous requests before the Worker. Test authenticated HTML in Vitest.
    assert.match(
      res.headers.get("location") ?? "",
      /^https:\/\/[\w-]+\.cloudflareaccess\.com\//,
    );
    continue;
  }
  assert.equal(res.status, path === "/admin" ? 403 : 200, path);
  const csp = res.headers.get("content-security-policy") ?? "";
  assert.match(csp, /script-src 'self'/);
  assert.match(csp, /style-src 'self'/);
  assert.doesNotMatch(csp, /unsafe-inline/i);
  if (res.status === 200)
    assert.doesNotMatch(
      await res.text(),
      /<style\b|<script(?![^>]* src=)|\s(?:style|on\w+)=/i,
    );
}
assert.equal((await fetch(base + "/api/me")).status, 401);
assert.equal(
  (await fetch(base + "/mcp/c/not-found", { method: "POST" })).status,
  401,
);
assert.equal((await fetch(base + "/mcp/code")).status, 404);
const health = await fetch(base + "/health");
assert.equal(health.status, 200);
assert.equal(((await health.json()) as { ok: boolean }).ok, true);
assert.equal((await fetch(base + "/mcp/fq")).status, 404);
const hub = await fetch(base + "/mcp", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  },
  body: JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: "search_tools", arguments: {} },
  }),
});
assert.equal(hub.status, 200);
const discovery = (await hub.json()) as {
  result: { content: { text: string }[] };
};
assert.equal(JSON.parse(discovery.result.content[0].text).tools.length, 51);
for (const entry of catalog) {
  const probe = await fetch(base + new URL(endpoint(entry)).pathname);
  assert.equal(probe.status, 405);
  assert.equal(probe.headers.get("Allow"), "POST");
  for (const method of ["initialize", "tools/list"]) {
    const r = await fetch(base + new URL(endpoint(entry)).pathname, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "MCP-Protocol-Version": "2025-11-25",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method,
        params:
          method === "initialize"
            ? {
                protocolVersion: "2025-11-25",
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
        tools: { name: string; outputSchema?: unknown }[];
        protocolVersion: string;
      };
    };
    if (method === "initialize") {
      assert.equal(result.protocolVersion, "2025-11-25");
      if (entry.kind === "service")
        assert.equal(result.serverInfo.name, entry.service);
    } else {
      if (entry.slug === "tomato-novel") {
        assert.equal(result.tools.length, 28);
        assert.equal(result.tools.filter((t) => t.outputSchema).length, 8);
      }
      if (entry.slug === "bilibili") {
        assert.equal(result.tools.length, 16);
        assert.equal(result.tools.filter((t) => t.outputSchema).length, 9);
        const response = await fetch(base + "/mcp/bilibili", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            method: "tools/call",
            id: 2,
            params: { name: "bili_resolve", arguments: { input: "av170001" } },
          }),
        });
        assert.equal(
          ((await response.json()) as any).result.structuredContent.aid,
          "170001",
        );
      }
      assert.deepEqual(
        result.tools.map((t) => t.name).sort(),
        [...entry.tools.map((t) => t.name), "submit_feedback"].sort(),
      );
    }
    console.log(entry.slug, method, "OK");
  }
}
