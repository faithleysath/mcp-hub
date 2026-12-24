import assert from "node:assert/strict";
import { catalog, endpoint, meta } from "../catalog/index.ts";
const base = process.env.SMOKE_BASE ?? "https://mcp.isok.dev";

type ServiceState = { status: string };
export function active(
  states: Record<string, ServiceState>,
  health: { ok: boolean; services: { slug: string; status: string }[] },
) {
  assert.equal(health.ok, true);
  return catalog.filter((e) => {
    const status = states[e.slug]?.status;
    assert.ok(status === "maintenance" || status === "online", e.slug);
    assert.equal(
      health.services.find((s) => s.slug === e.slug)?.status,
      status,
    );
    return status === "online";
  });
}
async function checkProtocol(path: string, online: boolean) {
  const version = "2026-07-28";
  const prefix = "io.modelcontextprotocol/";
  const post = async (method: string, modern: boolean) => {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": modern ? version : "2024-11-05",
    };
    const params: Record<string, unknown> = {};
    if (modern) {
      headers["Mcp-Method"] = method;
      params._meta = {
        [prefix + "protocolVersion"]: version,
        [prefix + "clientCapabilities"]: {},
        [prefix + "clientInfo"]: { name: "smoke", version: "1" },
      };
      if (method === "tools/call") {
        headers["Mcp-Name"] = "search_tools";
        params.name = "search_tools";
        params.arguments = {};
      }
    }
    const r = await fetch(base + path, {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
    assert.equal(r.status, online ? 200 : 503, path + " " + method);
    return ((await r.json()) as any).result;
  };
  const discover = await post("server/discover", true);
  if (!online) return;
  assert.deepEqual(discover.supportedVersions, [
    "2026-07-28",
    "2025-11-25",
    "2025-06-18",
    "2025-03-26",
    "2024-11-05",
    "2024-10-07",
  ]);
  assert.ok(discover.capabilities.tools);
  for (const result of [discover, await post("tools/list", true)]) {
    assert.equal(result.resultType, "complete");
    assert.ok(result._meta[prefix + "serverInfo"].name);
    assert.equal(result.cacheScope, "public");
    assert.ok(Number.isInteger(result.ttlMs) && result.ttlMs >= 0);
  }
  if (path === "/mcp") {
    assert.match(
      discover.instructions,
      /search_tools.*run_code.*submit_feedback.*explicit consent/,
    );
    const called = await post("tools/call", true);
    assert.equal(called.resultType, "complete");
    assert.deepEqual(
      called.structuredContent,
      JSON.parse(called.content[0].text),
    );
  }
  const legacy = await post("tools/list", false);
  for (const key of ["resultType", "ttlMs", "cacheScope"])
    assert.ok(!(key in legacy));
  for (const tool of legacy.tools)
    for (const key of ["annotations", "title", "outputSchema"])
      assert.ok(!(key in tool));
}
export async function smoke() {
  const state = await fetch(base + "/api/services");
  assert.equal(state.status, 200);
  const health = await fetch(base + "/health");
  assert.equal(health.status, 200);
  const live = active(
    (await state.json()) as Record<string, ServiceState>,
    (await health.json()) as Parameters<typeof active>[1],
  );
  await checkProtocol("/mcp", true);
  let directFeedback;
  for (const method of ["initialize", "tools/list"]) {
    const r = await fetch(base + "/mcp", {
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
    const { result } = (await r.json()) as any;
    if (method === "initialize") {
      assert.equal(result.protocolVersion, "2025-11-25");
      assert.match(
        result.instructions,
        /search_tools.*run_code.*submit_feedback.*explicit consent/,
      );
    } else {
      const [search, run, feedback] = result.tools;
      if (live.length)
        assert.deepEqual(
          search.inputSchema.properties.service.enum,
          live.map((e) => e.slug),
        );
      else assert.deepEqual(search.inputSchema.properties.service.not, {});
      assert.deepEqual(feedback.inputSchema.properties.service.enum, [
        "hub",
        ...live.map((e) => e.slug),
      ]);
      assert.deepEqual(search.outputSchema.required, [
        "items",
        "total",
        "limit",
        "returned",
        "cursor",
        "next_cursor",
      ]);
      assert.match(run.inputSchema.properties.code.description, /return/);
      assert.match(run.description, /16 read-only calls, 60s, 32 KiB/);
      assert.equal(feedback.inputSchema.properties.detail.minLength, 10);
      for (const key of ["tool_name", "repro"])
        assert.equal(feedback.inputSchema.properties[key].maxLength, 587);
      directFeedback = structuredClone(feedback);
      delete directFeedback.inputSchema.properties.service;
      directFeedback.inputSchema.required =
        directFeedback.inputSchema.required.filter(
          (key: string) => key !== "service",
        );
      for (const tool of result.tools) {
        assert.ok(tool.title && tool.annotations);
        assert.equal(tool.inputSchema.additionalProperties, false);
        assert.equal(tool.outputSchema.type, "object");
      }
      assert.deepEqual(
        result.tools.map((t: { name: string }) => t.name).sort(),
        ["run_code", "search_tools", "submit_feedback"],
      );
    }
  }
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
    if (res.status === 200) {
      const html = await res.text();
      assert.match(
        html,
        /rel="preload" as="font"[^>]*href="\/assets\/[^"]+\.woff2"[^>]*>\s*<link rel="stylesheet"/,
      );
      assert.doesNotMatch(
        html,
        /<style\b|<script(?![^>]* src=)|\s(?:style|on\w+)=/i,
      );
    }
  }
  assert.equal((await fetch(base + "/api/me")).status, 401);
  assert.equal(
    (await fetch(base + "/mcp/c/not-found", { method: "POST" })).status,
    401,
  );
  assert.equal((await fetch(base + "/mcp/code")).status, 404);
  assert.equal((await fetch(base + "/mcp/fq")).status, 404);
  const signatures: string[] = [];
  let cursor: string | undefined;
  const total = live.reduce((n, e) => n + e.tools.length, 0);
  do {
    const hub = await fetch(base + "/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "MCP-Protocol-Version": "2025-11-25",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "search_tools", arguments: { cursor } },
      }),
    });
    assert.equal(hub.status, 200);
    const discovery = (await hub.json()) as {
      result: { content: { text: string }[]; structuredContent: unknown };
    };
    const payload = JSON.parse(discovery.result.content[0].text);
    assert.deepEqual(discovery.result.structuredContent, payload);
    assert.equal(payload.total, total);
    assert.equal(!!payload.notice, live.length !== catalog.length);
    assert.ok(!("limits" in payload));
    assert.equal(payload.returned, payload.items.length);
    for (const t of payload.items) {
      assert.ok(
        live.some((e) =>
          e.tools.some((tool) => e.slug + "." + tool.name === t.id),
        ),
      );
      assert.doesNotMatch(t.signature, /Promise<unknown>/);
      signatures.push(t.signature.split("(")[0]);
    }
    cursor = payload.next_cursor;
    if (cursor) {
      assert.ok(payload.items.length > 0 && signatures.length < total);
      assert.equal(cursor, String(signatures.length));
    }
  } while (cursor);
  assert.deepEqual(
    signatures.sort(),
    live
      .flatMap((e) =>
        e.tools.map((t) => "hub." + e.slug.replaceAll("-", "_") + "." + t.name),
      )
      .sort(),
  );
  for (const entry of catalog) {
    await checkProtocol(
      new URL(endpoint(entry)).pathname,
      live.includes(entry),
    );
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
      if (!live.includes(entry)) {
        assert.equal(r.status, 503);
        continue;
      }
      assert.equal(r.status, 200);
      const { result } = (await r.json()) as {
        result: {
          serverInfo: { name: string };
          tools: {
            name: string;
            description?: string;
            outputSchema?: { type?: string };
          }[];
          protocolVersion: string;
        };
      };
      if (method === "initialize") {
        assert.equal(result.protocolVersion, "2025-11-25");
        assert.equal(result.serverInfo.name, meta[entry.slug].serverInfo.name);
      } else {
        assert.deepEqual(
          result.tools.find((t) => t.name === "submit_feedback"),
          directFeedback,
        );
        for (const tool of result.tools) {
          assert.ok(tool.description?.trim());
          assert.equal(tool.outputSchema?.type, "object");
        }
        assert.equal(result.tools.length, entry.tools.length + 1);
        if (entry.slug === "netease-music") {
          const response = await fetch(base + "/mcp/netease-music", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "MCP-Protocol-Version": "2025-11-25",
              Accept: "application/json, text/event-stream",
            },
            body: JSON.stringify({
              jsonrpc: "2.0",
              method: "tools/call",
              id: 2,
              params: { name: "get_charts", arguments: { limit: 1 } },
            }),
          });
          assert.equal(response.status, 200);
          const { result } = (await response.json()) as any;
          assert.match(result.structuredContent.items[0].id, /^\d+$/);
          assert.ok(result.structuredContent.freshness.ttl_sec > 0);
        }
        if (entry.slug === "bilibili") {
          assert.equal(entry.tools.length, 32);
          const response = await fetch(base + "/mcp/bilibili", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "MCP-Protocol-Version": "2025-11-25",
              Accept: "application/json, text/event-stream",
            },
            body: JSON.stringify({
              jsonrpc: "2.0",
              method: "tools/call",
              id: 2,
              params: {
                name: "resolve_link",
                arguments: { input: "av170001?p=2" },
              },
            }),
          });
          const d = ((await response.json()) as any).result.structuredContent;
          assert.equal(d.aid, "170001");
          assert.equal(d.part, 2);
          assert.equal(d.freshness.ttl_sec, 0);
        }
        assert.deepEqual(
          result.tools.map((t) => t.name).sort(),
          [...entry.tools.map((t) => t.name), "submit_feedback"].sort(),
        );
      }
      console.log(entry.slug, method, "OK");
    }
  }
}
if (import.meta.main) await smoke();
