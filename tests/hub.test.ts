import { it, expect, vi } from "vitest";
import { generateKeyPair, exportJWK, SignJWT } from "jose";
import gateway, { type Env } from "../apps/gateway";
import { catalog, endpoint, tiers } from "../catalog";
import { readFileSync } from "node:fs";
import { Busy, Expired, serialize } from "../servers/tomato-novel/src/guard";
import { boundedBody, TooLarge } from "../shared/body";
const ok = async () => ({ success: true });
const env = {
  MINUTE: { limit: ok },
  BURST: { limit: ok },
  TOMATO_NOVEL: {
    fetch: async () => Response.json({ result: { isError: true } }),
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
  const config = JSON.parse(
    readFileSync("apps/gateway/wrangler.jsonc", "utf8"),
  );
  expect(new Set(catalog.map((e) => e.slug)).size).toBe(catalog.length);
  for (const e of catalog) {
    expect(e.slug).toMatch(/^[a-z0-9-]+$/);
    expect(new Set(e.tools.map((t) => t.name)).size).toBe(e.tools.length);
    if (e.kind === "service")
      expect(config.services).toContainEqual({
        binding: e.binding,
        service: e.service,
      });
    expect(config.ratelimits.map((r: any) => r.simple.limit)).toEqual(
      Object.values(tiers[e.tier]),
    );
  }
  expect(catalog[0].tools).toHaveLength(19);
});
it("rejects batches, malformed and oversized JSON, accepts exact boundary", async () => {
  expect((await post("[]")).status).toBe(400);
  const ping = '{"method":"ping","jsonrpc":"2.0","id":1}';
  expect((await post(ping.padEnd(65536))).status).toBe(200);
  expect((await post(ping.padEnd(65537))).status).toBe(413);
  await expect(boundedBody(new Response("12345"), 4)).rejects.toThrow(TooLarge);
});
it("ignores forwarded IP, records low-cardinality tool errors only", async () => {
  const limit = vi.fn(ok);
  const writeDataPoint = vi.fn();
  await post(
    JSON.stringify({
      jsonrpc: "2.0",
      method: "tools/call",
      params: { name: "search_works", arguments: { query: "private words" } },
    }),
    { ...env, MINUTE: { limit }, EVENTS: { writeDataPoint } },
  );
  await Promise.all(waits);
  expect(limit).toHaveBeenCalledWith({ key: "127.0.0.1" });
  const point = writeDataPoint.mock.calls[0][0];
  expect(point.blobs.slice(0, 4)).toEqual([
    "tomato-novel",
    "tools/call",
    "search_works",
    "error",
  ]);
  expect(point.blobs[6]).toMatch(/^[a-f0-9]{8}$/);
  expect(JSON.stringify(point)).not.toMatch(/private words|127\.0\.0\.1/);
});
it.each([
  ["MINUTE", "60"],
  ["BURST", "10"],
])("429 for %s", async (key, retry) => {
  const writeDataPoint = vi.fn();
  const res = await post("{}", {
    ...env,
    [key]: { limit: async () => ({ success: false }) },
    EVENTS: { writeDataPoint },
  });
  expect(res.status).toBe(429);
  expect(res.headers.get("Retry-After")).toBe(retry);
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
    SQL: { query: vi.fn(async () => ({ data: [] })) },
  } as unknown as Env;
  const get = (path: string, jwt = "", config = e) =>
    gateway.fetch(
      new Request("https://example.invalid" + path, {
        headers: { "Cf-Access-Jwt-Assertion": jwt },
      }),
      config,
      ctx,
    );
  for (const path of ["/admin", "/admin/sub", "/api/admin/metrics"])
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
    expect((await get("/api/admin/metrics", jwt)).status).toBe(200);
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
it("bounds queued calls to eight, expires and propagates cancellation", async () => {
  const signal = new AbortController().signal;
  let aborted = false;
  const first = serialize(
    signal,
    (s) =>
      new Promise<void>((resolve) =>
        s.addEventListener("abort", () => {
          aborted = true;
          resolve();
        }),
      ),
    25,
  );
  const queue = Array.from({ length: 8 }, () =>
    serialize(signal, async () => 1),
  );
  await expect(serialize(signal, async () => 2)).rejects.toThrow(Busy);
  await expect(first).rejects.toThrow(Expired);
  await Promise.all(queue);
  expect(aborted).toBe(true);
});
