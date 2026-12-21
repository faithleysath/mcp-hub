import { limiterFixture } from "./limit-fixture";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import worker from "../servers/tomato-novel/src";
import { wasmCall, initWasm } from "../servers/tomato-novel/src/wasm-core";
import { UpstreamError } from "../servers/tomato-novel/src/client";
import {
  normalizeDirectory,
  normalizeMediaItem,
} from "../servers/tomato-novel/src/normalize";
vi.mock("../servers/tomato-novel/src/wasm-core", () => ({
  wasmCall: vi.fn(),
  initWasm: vi.fn(),
  setSignal: vi.fn(),
  setWasmStorage: vi.fn(),
}));
import { it, expect, vi } from "vitest";
import { generateKeyPair, exportJWK, SignJWT } from "jose";
import gateway, { type Env } from "../apps/gateway";
import { catalog, endpoint, tiers } from "../catalog";
import { readFileSync } from "node:fs";
import { Busy, Expired, serialize } from "../servers/tomato-novel/src/guard";
import { boundedBody, TooLarge } from "../shared/body";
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
it("ignores forwarded IP, records low-cardinality tool errors only", async () => {
  const limit = vi.fn(ok);
  const writeDataPoint = vi.fn();
  await post(
    JSON.stringify({
      jsonrpc: "2.0",
      method: "tools/call",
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
    expect(await (await get("/api/admin/metrics", jwt)).json()).toEqual(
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

const url = endpoint(catalog[0]);
const backend = (r: Request) =>
  worker.fetch(r, { TOMATO_NOVEL_CONFIG: {} as KVNamespace });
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
    const r = await post('{"jsonrpc":"2.0","method":"ping","id":1}', {
      ...env,
      EVENTS: { writeDataPoint },
      TOMATO_NOVEL: {
        fetch: async () =>
          new Response(null, {
            status,
            headers: { "X-MCP-Outcome": outcome, "X-MCP-Kv-Err": "1,0" },
          }),
      } as unknown as Fetcher,
    });
    await Promise.all(waits);
    expect(writeDataPoint.mock.calls[0][0].blobs[3]).toBe(outcome);
    expect(r.headers.has("X-MCP-Kv-Err")).toBe(false);
  },
);
it("slices before reading chapters and prefers series identity", () => {
  const skip = {
    get title() {
      throw Error("off-page");
    },
  };
  expect(
    normalizeDirectory(
      { data: { item_data_list: [skip, { item_id: 7 }, skip] } },
      "1",
      1,
      1,
    ),
  ).toMatchObject({ chapters: [{ index: 2, item_id: "7" }], next_offset: 2 });
  for (const kind of ["manju", "video"])
    expect(
      normalizeMediaItem({
        kind,
        episodeId: "4",
        book_data: { series_id_str: "3", series_id: 2 },
      }),
    ).toMatchObject({ id: "3", episode_id: "4" });
});
it("readiness and static API lookup bypass the saturated queue", async ({
  onTestFinished,
}) => {
  const { client, call } = await connect();
  onTestFinished(() => client.close());
  vi.mocked(wasmCall).mockClear();
  let release!: () => void;
  const hold = new Promise<void>((resolve) => (release = resolve));
  const queue = Array.from({ length: 9 }, () =>
    serialize(new AbortController().signal, () => hold),
  );
  try {
    const r = await backend(new Request("https://internal/health"));
    expect(r.status).toBe(200);
    expect(initWasm).toHaveBeenCalled();
    expect((await call("list_read_apis", {})).total).toBe(22);
    expect(
      await call("resolve_link", {
        url: "https://fanqienovel.com/page/7663395604340411416",
      }),
    ).toEqual({ kind: "book", book_id: "7663395604340411416" });
    expect(wasmCall).not.toHaveBeenCalled();
    const busy = await backend(
      new Request("https://internal/mcp", {
        method: "POST",
        body: '{"method":"tools/call"}',
      }),
    );
    expect(busy.status).toBe(429);
    expect(busy.headers.get("X-MCP-Queue-Ms")).toBe("0");
    expect(busy.headers.get("X-MCP-Exec-Ms")).toBe("0");
    expect(busy.headers.get("X-MCP-Kv-Err")).toBe("0,0");
    expect(busy.headers.get("X-MCP-Outcome")).toBe("busy");
  } finally {
    release();
    await Promise.all(queue);
  }
});
const mock = vi.mocked(wasmCall);
function reply(json: unknown, status = 200) {
  mock.mockResolvedValueOnce({ status, json });
}
async function connect() {
  const trace: string[] = [];
  const e = { ...env, TOMATO_NOVEL: { fetch: backend } as unknown as Fetcher };
  const client = new Client({ name: "sdk-test", version: "1" });
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    fetch: async (input, init) => {
      const req = new Request(input as string, init as RequestInit);
      const method =
        req.method === "POST"
          ? (await req.clone().json<{ method: string }>()).method
          : req.method;
      const res = await gateway.fetch(req, e, ctx);
      trace.push(method + ":" + res.status);
      return res;
    },
  });
  await client.connect(transport);
  const { tools } = await client.listTools();
  async function call(
    name: string,
    args: Record<string, unknown>,
    error = false,
  ) {
    const r = await client.callTool({ name, arguments: args });
    const body = (r.content as { text: string }[])[0].text;
    const data = JSON.parse(body);
    expect(body).toBe(JSON.stringify(data));
    expect(body.length).toBeLessThanOrEqual(60000);
    expect(!!r.isError, name + " " + data.code).toBe(error);
    if (error)
      expect(data).toMatchObject({
        code: expect.any(String),
        message: expect.any(String),
        retryable: expect.any(Boolean),
        next_action: expect.any(String),
      });
    else if (tools.find((t) => t.name === name)?.outputSchema)
      expect(r.structuredContent).toEqual(data);
    return data;
  }
  return { client, tools, trace, call };
}
it("resolves only trusted book links without disclosing share data", async ({
  onTestFinished,
}) => {
  const { client, call } = await connect();
  const fetcher = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", fetcher);
  onTestFinished(async () => {
    vi.unstubAllGlobals();
    await client.close();
  });
  const book_id = "7663395604340411416";
  const book = { kind: "book", book_id };
  const short = "https://changdunovel.com/t/mKvYCXOehws/";
  const privateQuery = "user_id=alice&did=device42&encrypt_did=hidden42";
  const location =
    "https://changdunovel.com/ug/pages/book-share?book_id=" +
    book_id +
    "&" +
    privateQuery +
    "&zlink=https://example.org";
  const redirect = (url: string) =>
    new Response(null, { status: 302, headers: { Location: url } });
  const resolve = (url: string) =>
    client.callTool({ name: "resolve_link", arguments: { url } });
  const clean = (result: unknown) => {
    expect(JSON.stringify(result)).not.toMatch(
      /https?:|location|user_id|did|alice|device42|hidden42/i,
    );
  };
  for (const url of [
    "https://fanqienovel.com/page/" + book_id,
    "https://fanqienovel.com:443/?book_id=" + book_id,
  ])
    expect(await call("resolve_link", { url })).toEqual(book);
  const unsafe = [
    "https://changdunovel.com.evil.test",
    "http://changdunovel.com",
    "https://changdunovel.com:444",
    "https://127.0.0.1",
    "https://[::1]",
    "https://alice:password@changdunovel.com",
    "https://alice@fanqienovel.com",
  ];
  for (const base of unsafe)
    await call(
      "resolve_link",
      { url: base + "/t/test?book_id=" + book_id },
      true,
    );
  await call(
    "resolve_link",
    { url: "https://fanqienovel.com/?book_id=123x" },
    true,
  );
  expect(fetcher).not.toHaveBeenCalled();

  fetcher.mockResolvedValueOnce(redirect(location));
  const success = await resolve(short + "?" + privateQuery);
  expect(success.structuredContent).toEqual(book);
  clean(success);
  expect(fetcher).toHaveBeenCalledExactlyOnceWith(short, {
    redirect: "manual",
    signal: expect.any(AbortSignal),
  });
  for (const target of [
    ...unsafe.map((base) => base + "/page/" + book_id),
    "/share?zlink=" + encodeURIComponent(location),
    "/share?book_id=12345&" + privateQuery,
  ]) {
    fetcher.mockClear().mockResolvedValueOnce(redirect(target));
    const failure = await resolve(short);
    expect(failure.isError).toBe(true);
    clean(failure);
    expect(fetcher).toHaveBeenCalledTimes(1);
  }
  fetcher.mockClear().mockRejectedValueOnce(new Error(location));
  const failure = await resolve(short);
  expect(failure.isError).toBe(true);
  clean(failure);
  fetcher.mockClear().mockImplementation(async () => redirect("/t/next/"));
  await call("resolve_link", { url: short }, true);
  expect(fetcher).toHaveBeenCalledTimes(3);
});

it("filters and pages the static API directory without guest calls", async ({
  onTestFinished,
}) => {
  const { client, tools, call } = await connect();
  onTestFinished(() => client.close());
  mock.mockClear();
  expect(client.getInstructions()).toContain("list_read_apis");
  expect(tools.find((t) => t.name === "call_read_api")?.description).toContain(
    "list_read_apis",
  );
  const list = (args: Record<string, unknown> = {}) =>
    call("list_read_apis", args);
  const first = await list();
  expect(first).toMatchObject({
    total: 22,
    returned: 20,
    next_offset: 20,
    has_more: true,
  });
  expect(first.categories).toContain("series");
  const tail = await list({ offset: first.next_offset, limit: 2 });
  expect(tail).toMatchObject({
    returned: 2,
    next_offset: null,
    has_more: false,
  });
  expect([...first.apis, ...tail.apis].some((api) => api.alias_of)).toBe(false);
  expect((await list({ offset: 50 })).apis).toEqual([]);
  const exact = "/api/v1/series/{id}/comments";
  const detail = await list({ path: exact });
  expect(detail.total).toBe(1);
  expect(detail.apis[0].query_params).toContainEqual(
    expect.objectContaining({
      name: "count",
      type: "integer",
      required: false,
      default: 10,
    }),
  );
  expect((await list({ path: exact + "/" })).apis[0].path).toBe(
    exact + "/{comment_id}/replies",
  );
  expect((await list({ keyword: "PLAYLET_ITEM_DURATION" })).apis[0].path).toBe(
    "/api/v1/videos/{vid}/danmaku",
  );
  expect((await list({ keyword: "剧评", category: "comment" })).total).toBe(2);
  expect((await list({ category: "audio", keyword: "/series/" })).total).toBe(
    0,
  );
  const alias = "/api/v1/books/{id}";
  expect(
    (await list({ path: alias, include_aliases: true })).apis[0],
  ).toMatchObject({
    alias_of: alias + "/detail",
    preferred_tool: "get_book_detail",
  });
  await call("list_read_apis", { limit: 51 }, true);
  expect(mock).not.toHaveBeenCalled();
});

it("dispatches every listed template through the real read-only path guard", async ({
  onTestFinished,
}) => {
  const { client, call, tools } = await connect();
  onTestFinished(() => client.close());
  const { apis, returned, total } = await call("list_read_apis", {
    include_aliases: true,
    limit: 50,
  });
  expect(total).toBe(27);
  expect(returned).toBe(total);
  expect(
    apis.filter((api: { alias_of?: string }) => api.alias_of),
  ).toHaveLength(5);
  const paths = new Set<string>();
  const primary = new Set([
    "search",
    "search/hot",
    "recommend/homepage",
    "recommend/series-feed",
    "category",
    "rank/123",
    "books/123/detail",
    "books/123/directory",
    "books/123/tones",
    "books/123/comments",
    "books/123/related",
    "books/123/chapters/summary",
    "items/123",
    "chapters/123",
    "chapters/123/novel",
    "chapters/123/reviews",
    "chapters/123/timeline",
    "audio/books/123/chapters/123",
    "series/123",
    "manga/123",
    "authors/123",
  ]);
  for (const api of apis) {
    const path = api.path.replace(/\{(\w+)\}/g, (_: string, name: string) => {
      expect(api.path_params).toContainEqual(
        expect.objectContaining({ name, type: "string" }),
      );
      return "123";
    });
    expect(path).toMatch(/^\/api\/v1\/[a-zA-Z0-9_./-]+$/);
    const route = path.slice(8);
    expect(primary.has(route)).toBe(false);
    expect(route).not.toMatch(
      /^(search\/suggest|account\/|auth\/|comments\/123\/replies|chapters\/(batch|full))|\/(add|digg|reply)$/,
    );
    if (api.preferred_tool)
      expect(tools.some((t) => t.name === api.preferred_tool)).toBe(true);
    paths.add(path);
    reply({ code: 0 });
    await call("call_read_api", { path });
    expect(mock).toHaveBeenLastCalledWith(path, undefined);
  }
  expect(paths.size).toBe(total);
});

it("uses real Streamable HTTP including GET downgrade and validates five output schemas", async ({
  onTestFinished,
}) => {
  const { client, tools, trace, call } = await connect();
  onTestFinished(() => client.close());
  expect(trace).toEqual([
    "initialize:200",
    "notifications/initialized:202",
    "GET:405",
    "tools/list:200",
  ]);
  expect(tools).toHaveLength(28);
  expect(tools.filter((t) => t.outputSchema).map((t) => t.name)).toEqual([
    "search_works",
    "get_book_detail",
    "get_book_directory",
    "get_chapter_content",
    "get_book_tones",
    "resolve_link",
    "get_chapter_digest",
    "get_chapter_digests",
  ]);
  for (const t of tools.filter((t) => t.name !== "submit_feedback")) {
    expect(t.title).toMatch(/[\u4e00-\u9fff]/);
    expect(t.annotations).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    });
  }
  const book = { book_id: 1 };
  for (const mode of ["normal", "empty", "big"]) {
    const empty = mode === "empty",
      big = mode === "big";
    const value = big ? "x".repeat(70000) : empty ? "" : "标题";
    reply({
      search_tabs: [
        { tab_type: 3, data: empty ? [] : [{ book_id: 1, book_name: value }] },
      ],
    });
    const search = await call("search_works", {
      query: "书",
      tab_type: big ? 3 : "book",
    });
    expect(search.items.length).toBe(empty || big ? 0 : 1);
    reply({ data: { book_id: 1, book_name: value } });
    const detail = await call("get_book_detail", book);
    expect(detail.id).toBe("1");
    reply({
      data: { item_data_list: empty ? [] : [{ item_id: 1, title: value }] },
    });
    const dir = await call("get_book_directory", book);
    reply({
      data: { content_decrypted: true, content: empty ? "<p></p>" : value },
    });
    const chapter = await call("get_chapter_content", { item_id: 1 });
    expect(chapter.returned_chars).toBe(big ? 6000 : empty ? 0 : 2);
    reply({ data: { tts_tones: empty ? [] : [{ id: 97, title: value }] } });
    const tones = await call("get_book_tones", book);
    if (mode === "normal") expect(tones.tts_tones[0].id).toBe("97");
    if (big)
      for (const data of [search, detail, dir, chapter, tones])
        expect(data.truncated).toBe(true);
  }
});
it("checks business codes, continuation failures, semantic tabs and bounded raw output", async ({
  onTestFinished,
}) => {
  const { client, call } = await connect();
  onTestFinished(() => client.close());
  for (const [name, args] of [
    ["get_book_detail", { book_id: 1 }],
    ["get_author_profile", { author_id: 2 }],
    ["call_read_api", { path: "/api/v1/test" }],
  ] as const) {
    reply({ code: "42", message: "private detail" });
    expect((await call(name, args, true)).code).toBe("business_42");
  }
  reply({ code: 42 });
  expect(
    (await call("call_read_api", { path: "/api/v1/test", allow_codes: [42] }))
      .code,
  ).toBe(42);
  reply({ long: '"'.repeat(70000) });
  expect(await call("call_read_api", { path: "/api/v1/test" })).toMatchObject({
    truncated: true,
    preview: expect.any(String),
  });
  reply({ code: 1301008 });
  expect(
    await call("get_chapter_timeline", { item_id: 3, tone_id: 97 }),
  ).toMatchObject({ available: false, tone_id: "97" });
  reply({ data: {} });
  await call("get_audio_source", { book_id: 1, item_id: 2, tone_id: 97 });
  expect(mock).toHaveBeenLastCalledWith("/api/v1/audio/books/1/chapters/2", {
    tone_id: "97",
  });
  reply({});
  expect(
    (await call("get_rank_board", { rank_id: 1, algo_type: 2 })).rank_name,
  ).toBeNull();
  reply({ search_tabs: [{ tab_type: 2 }] });
  expect(
    (await call("search_works", { query: "a", tab_type: "book" }, true)).code,
  ).toBe("tab_unavailable");
  for (const tab_type of ["drama", 8]) {
    reply({ code: 99 });
    expect(
      (await call("get_homepage", { tab_type, cell_id: 123, offset: 1 }, true))
        .code,
    ).toBe("feed_failed");
  }
  mock.mockRejectedValueOnce(
    new UpstreamError("上游完整目录超过 4 MiB，非分页参数问题", {
      status: 413,
    }),
  );
  expect(
    (await call("get_book_directory", { book_id: 1 }, true)).message,
  ).toContain("非分页");
  for (const args of [
    { book_id: "abc" },
    { book_id: 1, limit: 201 },
    { book_id: 1e18 },
  ])
    await call("get_book_directory", args, true);
});
it("pages local collections and both chapter sources", async ({
  onTestFinished,
}) => {
  const { client, call } = await connect();
  onTestFinished(() => client.close());
  const rows = Array.from({ length: 120 }, (_, i) => ({
    item_id: i + 1,
    id: i + 1,
    book_id: i + 1,
    vid: i + 1,
  }));
  for (const [name, args, data, count] of [
    ["get_book_directory", { book_id: 1 }, { item_data_list: rows }, 25],
    ["get_categories", {}, { down_category: rows }, 30],
    [
      "get_series_detail",
      { series_id: 1 },
      { video_data: { series_id: 1, video_list: rows } },
      20,
    ],
    [
      "get_manga_images",
      { item_id: 1, book_id: 2 },
      { images: rows.map((x) => String(x.id)) },
      20,
    ],
    [
      "get_author_profile",
      { author_id: 1 },
      { user_id: 1, author_book_info: rows },
      10,
    ],
    [
      "get_chapter_timeline",
      { item_id: 1 },
      { speech_text: rows.map(() => "[1,1]<1,1,1>词").join("\n") },
      100,
    ],
  ] as const) {
    reply({ data });
    expect(await call(name, { ...args, offset: 1 })).toMatchObject({
      offset: 1,
      returned: count,
      has_more: true,
      next_offset: count + 1,
    });
  }
  reply({
    data: {
      item_data_list: rows.map((r) => ({ ...r, title: "章".repeat(4000) })),
    },
  });
  const clipped = await call("get_book_directory", { book_id: 1, offset: 2 });
  expect(clipped.truncated).toBe(true);
  expect(clipped.next_offset).toBe(2 + clipped.chapters.length);
  reply({ data: { content_decrypted: true, content: '"'.repeat(50000) } });
  const escaped = await call("get_chapter_content", {
    item_id: 1,
    max_chars: 50000,
  });
  expect(escaped.next_offset).toBe(escaped.content.length);
  expect(escaped.has_more).toBe(true);
  for (const legacy of [false, true]) {
    if (legacy) reply({}, 500);
    reply({ data: { content_decrypted: true, content: "abcdef" } });
    expect(
      await call("get_chapter_content", {
        item_id: 1,
        offset: 2,
        max_chars: 2,
      }),
    ).toMatchObject({ content: "cd", total_chars: 6, next_offset: 4 });
  }
});

it("links chapter previews, item lookup and paged adaptations to existing tools", async ({
  onTestFinished,
}) => {
  const { client, call, tools } = await connect();
  onTestFinished(() => client.close());
  expect(
    tools
      .filter((t) => t.name !== "submit_feedback")
      .map((t) => [t.name, t.title])
      .sort(),
  ).toEqual(catalog[0].tools.map((t) => [t.name, t.title]).sort());
  const book_id = "6982529841564224526";
  reply({
    code: "200",
    data: { summary_item_data: [{ item_id: 3, summary: "上游预览" }] },
  });
  const previews = await call("get_chapter_summaries", {
    book_id,
    item_ids: [3, "4"],
  });
  expect(previews).toMatchObject({
    book_id,
    returned: 1,
    summaries: [{ item_id: "3", summary: "上游预览" }],
    missing_item_ids: ["4"],
  });
  expect(mock).toHaveBeenLastCalledWith(
    "/api/v1/books/" + book_id + "/chapters/summary",
    { item_ids: ["3", "4"] },
  );
  reply({
    code: 0,
    data: [
      {
        book_id,
        item_id: "3",
        title: "第一章",
        book_name: "作品",
        chapter_number: "1",
      },
    ],
  });
  const item = await call("get_item_info", { item_id: 3 });
  expect(item).toMatchObject({
    book_id,
    item_id: "3",
    title: "第一章",
    chapter_number: 1,
  });
  reply({ data: { book_id } });
  expect((await call("get_book_detail", { book_id: item.book_id })).id).toBe(
    book_id,
  );
  reply({
    seriesId: "99",
    lastMatchedChapterId: "4",
    chapters: [3, 4].map((chapterId) => ({
      chapterId,
      seriesId: 99,
      videoId: chapterId + 10,
    })),
  });
  const adaptation = await call("get_book_adaptation", {
    book_id: 1,
    limit: 1,
  });
  expect(mock).toHaveBeenLastCalledWith("/v1/books/1/adaptation", undefined);
  expect(adaptation).toMatchObject({
    matched: true,
    series_id: "99",
    next_offset: 1,
    chapters: [{ item_id: "3", series_id: "99", video_id: "13" }],
  });
  reply({ data: { video_data: { series_id: 99 } } });
  expect(
    (await call("get_series_detail", { series_id: adaptation.series_id }))
      .series_id,
  ).toBe("99");
});
it("keeps chapter review indexes and rejects uppercase business errors", async ({
  onTestFinished,
}) => {
  const { client, call } = await connect();
  onTestFinished(() => client.close());
  reply({ data: { data: { "0": { count: 2 } } } });
  const index = await call("get_chapter_reviews", { item_id: 2 });
  expect(index.paragraphs).toMatchObject([{ paragraph_index: 0, count: 2 }]);
  for (const payload of [
    { Code: 110001 },
    { BaseResp: { StatusCode: "110001" } },
  ]) {
    reply(payload);
    const err = await call(
      "call_read_api",
      { path: "/api/v1/books/1/reviews" },
      true,
    );
    expect(err.code).toBe("business_110001");
  }
});
it("carries selection and filter tokens from category tiles to cursor pages", async ({
  onTestFinished,
}) => {
  const { client, call } = await connect();
  onTestFinished(() => client.close());
  const selection =
    "category_id=2&category_type=7&genre_type=0&query_gender=2&selected_items=3%2C4&selected_item_from_front_page=3";
  const link =
    "dragon1967://categorySearch?categoryId=2&categoryName=分类&category_type=7&genreType=0&gender=2&selected_items=3%2C4&selected_item_from_front_page=3&source=front_category";
  const data = {
    category_tab_config: { tab_list: [{ category_tab: 1, tab_name: "男生" }] },
    category_tab_data: {
      category_tab: 1,
      cell_data: [
        {
          cell_name: "主题",
          atom_data: [
            {
              category_data: {
                category_id: 1,
                name: "无令牌",
                category_landpage_url:
                  "dragon1967://categorySearch?categoryId=1",
              },
            },
            {
              category_data: {
                category_id: 2,
                name: "分类",
                tag: 1,
                category_landpage_url: link,
              },
            },
          ],
        },
      ],
    },
  };
  reply({ data });
  const original = await call("get_categories", {});
  expect(original.categories).toEqual([
    { id: "1", name: "无令牌", group: "主题" },
    { id: "2", name: "分类", group: "主题" },
  ]);
  reply({ data });
  const page = await call("get_categories", {
    category_tab: 1,
    mode: "selection",
  });
  expect(mock).toHaveBeenLastCalledWith("/api/v1/category", {
    category_tab: 1,
  });
  expect(page.available).toBe(true);
  expect(page.categories).toEqual([
    { id: "2", name: "分类", dim: "1", hot: true, selection },
  ]);
  reply({
    items: [{ bookId: 7, title: "书籍", authorId: 8 }],
    filters: [{ id: "order", options: [{ id: "o_2" }] }],
    nextCursor: "40",
  });
  const result = await call("get_category_results", {
    selection: page.categories[0].selection,
  });
  expect(result.items[0]).toMatchObject({ book_id: "7", author_id: "8" });
  const group = result.filters[0];
  reply({
    items: [{ bookId: "9", title: "标题".repeat(40000) }],
    nextCursor: "80",
  });
  const clipped = await call("get_category_results", {
    selection,
    cursor: result.next_cursor,
    filters: { [group.id]: group.options[0].id },
  });
  expect(mock).toHaveBeenLastCalledWith("/v1/category-results", {
    selection,
    cursor: "40",
    filters: '{"order":"o_2"}',
  });
  expect(clipped).toMatchObject({
    next_cursor: "80",
    truncated: true,
    has_more: true,
  });
  expect(clipped).not.toHaveProperty("next_offset");
  reply({ items: [], nextCursor: null });
  expect(await call("get_category_results", { selection })).toMatchObject({
    items: [],
    has_more: false,
  });
});
it("distinguishes legitimate empty lists, missing items, and guest failures", async ({
  onTestFinished,
}) => {
  const { client, call } = await connect();
  onTestFinished(() => client.close());
  reply({ code: 0, data: { summary_item_data: [] } });
  expect(
    await call("get_chapter_summaries", { book_id: 1, item_ids: [2] }),
  ).toMatchObject({ summaries: [], missing_item_ids: ["2"] });
  reply({ data: [] });
  expect((await call("get_item_info", { item_id: 2 }, true)).code).toBe(
    "item_unavailable",
  );
  reply({ seriesId: "", chapters: [] });
  expect(await call("get_book_adaptation", { book_id: 1 })).toMatchObject({
    matched: false,
    series_id: null,
    chapters: [],
  });
  reply({ data: { down_category: [{ id: 1, name: "旧版分类" }] } });
  expect(await call("get_categories", { mode: "selection" })).toMatchObject({
    available: false,
    categories: [],
    message: expect.any(String),
  });
  for (const [name, args] of [
    ["get_chapter_summaries", { book_id: 1, item_ids: [2] }],
    ["get_book_adaptation", { book_id: 1 }],
    ["get_item_info", { item_id: 2 }],
    ["get_category_results", { selection: "abc" }],
    ["get_categories", { mode: "selection" }],
  ] as const) {
    for (const [status, data] of [
      [400, { success: false, error: "private" }],
      [200, { success: false, error: "private" }],
      [200, { code: 17 }],
      [200, {}],
    ] as const) {
      reply(data, status);
      expect(JSON.stringify(await call(name, args, true))).not.toContain(
        "private",
      );
    }
  }
});
it("rejects invalid inputs and restricted generic paths before the guest", async ({
  onTestFinished,
}) => {
  const { client, call } = await connect();
  onTestFinished(() => client.close());
  mock.mockClear();
  for (const path of [
    "/v1/categories",
    "/v1/auth/clear",
    "/api/v1/chapters/batch",
    "/api/v1/chapters/full",
    "/api/v1/account/history",
    "/api/v1/videos/1/danmaku/add",
    "/api/v1/comments/1/digg",
    "/api/v1/comments/1/reply",
    "/api/v1/series/1/comments/add",
  ])
    await call("call_read_api", { path }, true);
  for (const item_ids of [[], Array(21).fill(1), ["-1"]])
    await call("get_chapter_summaries", { book_id: 1, item_ids }, true);

  await call("get_category_results", { selection: "x", cursor: "bad" }, true);
  expect(mock).not.toHaveBeenCalled();
});
