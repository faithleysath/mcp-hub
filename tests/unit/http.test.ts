import { limiterFixture } from "./limit-fixture";

import { wasmCall, initWasm } from "../../servers/tomato-novel/src/wasm-core";

vi.mock("../../servers/tomato-novel/src/wasm-core", () => ({
  wasmCall: vi.fn(),
  initWasm: vi.fn(),
  setSignal: vi.fn(),
  setWasmStorage: vi.fn(),
}));
import { it, expect, vi } from "vitest";
import { generateKeyPair, exportJWK, SignJWT } from "jose";
import gateway, { type Env } from "../../gateway/router";
import { catalog, endpoint, tiers } from "../../catalog";
import { readFileSync } from "node:fs";

import { boundedBody, TooLarge } from "../../shared/crypto";
const ok = async () => ({ success: true });
const env = {
  EDGE_IP_GUARD: { limit: ok },
  LIMITER: { ...limiterFixture },
  TOMATO_NOVEL: {
    fetch: async () =>
      Response.json(
        { result: { isError: true } },
        { headers: { "X-MCP-Outcome": "tool_error" } },
      ),
  },
  EVENTS: { writeDataPoint: vi.fn() },
  IP_SALT: "test-only",
} as unknown as Env;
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
    new Request(endpoint(catalog[0]), {
      method: "POST",
      body,
      headers: { "X-Forwarded-For": "192.0.2.1" },
    }),
    e,
    ctx,
  );
}
it("catalog is unique and matches deployed limits and service bindings", () => {
  const config = JSON.parse(readFileSync("gateway/wrangler.jsonc", "utf8"));
  expect(new Set(catalog.map((e) => e.slug)).size).toBe(catalog.length);
  for (const e of catalog) {
    expect(e.slug).toMatch(/^[a-z0-9-]+$/);
    expect(new Set(e.tools.map((t) => t.name)).size).toBe(e.tools.length);
    if (e.kind === "service")
      expect(config.services).toContainEqual({
        binding: e.binding,
        service: e.service,
      });
    expect(config.ratelimits[0].simple.limit).toBeGreaterThan(
      tiers[e.tier].minute,
    );
  }
  expect(catalog[0].tools).toHaveLength(27);
});
it("rejects batches, malformed and oversized JSON, accepts exact boundary", async () => {
  expect((await post("[]")).status).toBe(400);
  const ping = '{"method":"ping","jsonrpc":"2.0","id":1}';
  expect((await post(ping.padEnd(65536))).status).toBe(200);
  expect((await post(ping.padEnd(65537))).status).toBe(413);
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
        new Request(endpoint(catalog[0]), {
          method: "POST",
          headers: { "MCP-Protocol-Version": version },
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
it("ignores forwarded IP, records low-cardinality tool errors only", async () => {
  const limit = vi.fn(ok);
  const writeDataPoint = vi.fn();
  await post(
    JSON.stringify({
      jsonrpc: "2.0",
      method: "tools/call",
      id: 1,
      params: { name: "search_works", arguments: { query: "private words" } },
    }),
    { ...env, EDGE_IP_GUARD: { limit }, EVENTS: { writeDataPoint } },
  );
  await Promise.all(waits);
  expect(limit).toHaveBeenCalledWith({ key: "127.0.0.1" });
  const point = writeDataPoint.mock.calls[0][0];
  expect(point.blobs.slice(0, 4)).toEqual([
    "tomato-novel",
    "tools/call",
    "search_works",
    "tool_error",
  ]);
  expect(point.blobs[6]).toMatch(/^[a-f0-9]{8}$/);
  expect(JSON.stringify(point)).not.toMatch(/private words|127\.0\.0\.1/);
});
it.each([60, 10])("429 for %s", async (retry) => {
  const writeDataPoint = vi.fn();
  const res = await post(
    JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    {
      ...env,
      LIMITER: {
        ...limiterFixture,
        get: () => ({ fetch: async () => Response.json(retry) }),
      } as unknown as Env["LIMITER"],
      EVENTS: { writeDataPoint },
    },
  );
  expect(res.status).toBe(429);
  expect(res.headers.get("Retry-After")).toBe(String(retry));
  expect(await res.json()).toHaveProperty("error");
  await Promise.all(waits);
  expect(writeDataPoint.mock.calls[0][0].blobs[3]).toBe("rate_limited");
});
it("fails closed and checks signature, audience, issuer, expiry and identity", async () => {
  const issuer = "https://example.cloudflareaccess.com";
  const email = "test@example.invalid";
  const e = {
    ...env,
    ACCESS_ALLOWED_EMAIL: email,
    ACCESS_ISSUER: issuer,
    ACCESS_AUD: "test",
    LEDGER: {
      idFromName: () => 1,
      get: () => ({ fetch: async () => Response.json(0) }),
    },
    SQL: {
      query: vi.fn(async () => ({
        data: ["busy", "rate_limited", "error", "tool_error", "timeout"].map(
          (outcome) => ({ outcome }),
        ),
      })),
    },
  } as unknown as Env;
  const get = (path: string, jwt = "", config = e) =>
    gateway.fetch(
      new Request("https://example.invalid" + path, {
        headers: { "Cf-Access-Jwt-Assertion": jwt },
      }),
      config,
      ctx,
    );
  for (const path of ["/admin", "/admin/sub", "/api/admin/overview"])
    expect((await get(path)).status).toBe(403);
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = await exportJWK(publicKey);
  vi.stubGlobal("fetch", async () =>
    Response.json({ keys: [{ ...jwk, kid: "test" }] }),
  );
  try {
    const sign = (claims = {}, key = privateKey) =>
      new SignJWT({
        email,
        iss: issuer,
        aud: "test",
        sub: "tester",
        exp: Math.floor(Date.now() / 1000) + 600,
        ...claims,
      })
        .setProtectedHeader({ alg: "RS256", kid: "test" })
        .sign(key);
    const jwt = await sign();
    expect((await get("/admin", jwt, env)).status).toBe(403);
    expect((await get("/admin", jwt)).status).toBe(200);
    expect(
      (await (await get("/api/admin/overview", jwt)).json<any>()).rows,
    ).toEqual(
      ["busy", "rate_limited", "error", "tool_error", "timeout"].map(
        (outcome, i) => ({ outcome, group: i > 2 ? "error" : outcome }),
      ),
    );
    for (const claims of [
      { email: "bad" },
      { iss: "bad" },
      { aud: "bad" },
      { exp: 1 },
    ])
      expect((await get("/admin", await sign(claims))).status).toBe(403);
    expect(
      (
        await get(
          "/admin",
          await sign({}, (await generateKeyPair("RS256")).privateKey),
        )
      ).status,
    ).toBe(403);
  } finally {
    vi.unstubAllGlobals();
  }
});
const url = endpoint(catalog[0]);
it("handles browser origins and SDK probes outside quotas and analytics", async () => {
  const limit = vi.fn(ok),
    writeDataPoint = vi.fn();
  const send = (method: string, origin?: string) =>
    gateway.fetch(
      new Request(url, { method, headers: origin ? { Origin: origin } : {} }),
      { ...env, EDGE_IP_GUARD: { limit }, EVENTS: { writeDataPoint } },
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
      "X-API-Key",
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
  expect(limit).not.toHaveBeenCalled();
  expect(writeDataPoint).not.toHaveBeenCalled();
  expect(await (await post("{")).json()).toMatchObject({
    id: null,
    error: { code: -32700 },
  });
  expect(await (await post('{"id":"x"}')).json()).toMatchObject({
    id: "x",
    error: { code: -32600 },
  });
});
it.each([
  ["busy", 429],
  ["timeout", 504],
  ["error", 502],
] as const)(
  "trusts internal outcome %s and strips diagnostics",
  async (outcome, status) => {
    const writeDataPoint = vi.fn();
    const r = await post(
      '{"jsonrpc":"2.0","method":"tools/call","params":{"name":"search_works"},"id":1}',
      {
        ...env,
        EVENTS: { writeDataPoint },
        TOMATO_NOVEL: {
          fetch: async () =>
            new Response(null, {
              status,
              headers: { "X-MCP-Outcome": outcome, "X-MCP-Kv-Err": "1,0" },
            }),
        } as unknown as Fetcher,
      },
    );
    await Promise.all(waits);
    expect(writeDataPoint.mock.calls[0][0].blobs[3]).toBe(outcome);
    expect(r.headers.has("X-MCP-Kv-Err")).toBe(false);
  },
);
