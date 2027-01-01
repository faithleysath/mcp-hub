import { atIndex } from "../../shared/indexed";
import { fixture, oauth } from "./db";
const auth = oauth("/mcp/tomato-novel");
import { it, expect, vi } from "vitest";
import gateway, { type Env } from "../../gateway/router";
import { catalog, endpoint } from "../../catalog";

import { boundedBody, TooLarge } from "../../shared/crypto";
const env = { DB: fixture().DB } as unknown as Env;
const waits: Promise<unknown>[] = [];
const ctx = {
  waitUntil: (p: Promise<unknown>) => waits.push(p),
} as unknown as ExecutionContext;
it("returns 404 for the retired endpoint", async () => {
  const request = new Request("https://mcp.isok.dev/mcp/fq", {
    method: "POST",
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
  });
  expect((await gateway.fetch(request, env, ctx)).status).toBe(404);
});

function post(body: string, e = env) {
  return gateway.fetch(
    new Request(endpoint(atIndex(catalog, 0)), {
      method: "POST",
      body,
      headers: { ...auth, "X-Forwarded-For": "192.0.2.1" },
    }),
    e,
    ctx,
  );
}
it("authenticates root control calls without loading the external catalog", async () => {
  const { DB } = fixture();
  const prepare = vi.spyOn(DB, "prepare");
  for (const method of [
    "initialize",
    "notifications/initialized",
    "ping",
    "tools/list",
  ]) {
    prepare.mockClear();
    const notification = method.startsWith("notifications/");
    const res = await gateway.fetch(
      new Request("https://mcp.isok.dev/mcp", {
        method: "POST",
        headers: oauth("/mcp"),
        body: JSON.stringify({
          jsonrpc: "2.0",
          method,
          ...(notification ? {} : { id: 1 }),
        }),
      }),
      { DB } as Env,
      ctx,
    );
    expect(res.status).toBe(notification ? 202 : 200);
    expect(
      prepare.mock.calls.some(([sql]) => /FROM upstreams\b/i.test(sql)),
    ).toBe(method === "tools/list");
  }
});
it("catalog slugs and tool names are unique", () => {
  expect(new Set(catalog.map((e) => e.slug)).size).toBe(catalog.length);
  for (const e of catalog) {
    expect(e.slug).toMatch(/^[a-z0-9-]+$/);
    expect(new Set(e.tools.map((t) => t.name)).size).toBe(e.tools.length);
  }
});
it("rejects batches, malformed and oversized JSON, accepts exact boundary", async () => {
  expect((await post("[]")).status).toBe(400);
  const ping = '{"method":"ping","jsonrpc":"2.0","id":1}';
  expect((await post(ping.padEnd(262144))).status).toBe(200);
  expect((await post(ping.padEnd(262145))).status).toBe(413);
  await expect(boundedBody(new Response("12345"), 4)).rejects.toThrow(TooLarge);
});
it("omits invalid ids only for modern errors, including before dispatch", async () => {
  for (const version of ["2026-07-28", "2025-11-25"]) {
    for (const body of [
      "{",
      ...[null, [], false, 1.25].map((id) =>
        JSON.stringify({ jsonrpc: "2.0", id, method: "tools/list" }),
      ),
    ]) {
      const r = await gateway.fetch(
        new Request(endpoint(atIndex(catalog, 0)), {
          method: "POST",
          headers: { ...auth, "MCP-Protocol-Version": version },
          body,
        }),
        env,
        ctx,
      );
      expect(r.status).toBe(400);
      const msg = await r.json();
      if (version === "2026-07-28") expect(msg).not.toHaveProperty("id");
      else expect(msg).toHaveProperty("id", null);
    }
  }
});
it("keeps legacy list cursor errors in a successful HTTP envelope", async () => {
  const res = await post(
    JSON.stringify({
      jsonrpc: "2.0",
      id: "page",
      method: "tools/list",
      params: { cursor: "1" },
    }),
  );
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({
    id: "page",
    error: { code: -32602 },
  });
});
it("handles browser origins and SDK probes", async () => {
  const url = endpoint(atIndex(catalog, 0));
  const send = (method: string, origin?: string) =>
    gateway.fetch(
      new Request(url, {
        method,
        headers: origin ? { ...auth, Origin: origin } : auth,
      }),
      env,
      ctx,
    );
  for (const method of ["GET", "DELETE"]) {
    const r = await send(method);
    expect(r.status).toBe(405);
    expect(r.headers.get("Allow")).toBe("POST");
  }
  for (const origin of [
    "https://mcp.isok.dev",
    "http://localhost:6274",
    "http://127.0.0.1:8000",
  ]) {
    const r = await send("OPTIONS", origin);
    expect(r.status).toBe(204);
    expect(r.headers.get("Vary")).toBe("Origin");
    expect(r.headers.get("Access-Control-Allow-Origin")).toBe(origin);
    expect(r.headers.get("Access-Control-Allow-Headers")).toContain(
      "Authorization",
    );
    expect(
      (await send("GET", origin)).headers.get("Access-Control-Allow-Origin"),
    ).toBe(origin);
  }
  for (const origin of [
    "null",
    "https://else.invalid",
    "http://localhost.attacker.invalid",
  ])
    expect((await send("POST", origin)).status).toBe(403);
  await Promise.all(waits);
  expect(await (await post("{")).json()).toMatchObject({
    id: null,
    error: { code: -32700 },
  });
  expect(await (await post('{"id":"x"}')).json()).toMatchObject({
    id: "x",
    error: { code: -32600 },
  });
});
