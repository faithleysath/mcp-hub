import { Ajv2020 } from "ajv/dist/2020.js";
import { toToolSchema } from "../../shared/mcp";
import { digestTool, digestsTool } from "../../shared/tools";
const ajv = new Ajv2020({ strict: false });
import { limiterFixture } from "../unit/limit-fixture";
import { DatabaseSync } from "node:sqlite";
import { it, expect, vi, afterEach } from "vitest";
import gateway, { type Env, HubLedger } from "../../gateway/router";
import { canonical } from "../../gateway/adapters/tomato";
import { MediaLedger } from "../../gateway/features/media";
import { Budget, type Submission } from "../../gateway/policy/ledger";
import { models } from "../../gateway/policy/ai";
import { search } from "../../gateway/codemode";
import { readFileSync } from "node:fs";
vi.mock("../../gateway/codemode/wasm", () => ({
  default: Reflect.construct(WebAssembly.Module, [
    readFileSync(
      "node_modules/@jitl/quickjs-wasmfile-release-sync/dist/emscripten-module.wasm",
    ),
  ]),
}));

afterEach(() => vi.unstubAllGlobals());
const plot = {
  summary: "小王出门散步遇雨归家。".repeat(9),
  key_events: ["出门", "归家"],
  characters: ["小王"],
  cliffhanger: null,
};
function setup() {
  const db = new DatabaseSync(":memory:");
  const storage = {
    sql: {
      exec(q: string, ...args: string[]) {
        const rows = db.prepare(q).all(...args);
        return { toArray: () => rows };
      },
    },
    transactionSync: (fn: () => unknown) => fn(),
  } as unknown as DurableObjectStorage;
  const cache = new Map<string, Response>();
  vi.stubGlobal("caches", {
    default: {
      match: async (k: string) => cache.get(k)?.clone(),
      put: async (k: string, v: Response) => cache.set(k, v),
    },
  });
  const run = vi.fn().mockResolvedValue({
    choices: [{ message: { content: JSON.stringify(plot) } }],
  });
  const limit = async () => ({ success: true });
  const fetch = vi.fn(async (r: Request) => {
    const { id, params } = await r.json<any>();
    const item_id = params.arguments.item_id;
    const data = item_id
      ? {
          item_id,
          title: "雨",
          content_decrypted: true,
          content: "小王出门。下雨了。小王归家。",
        }
      : params.name === "resolve_link"
        ? { book_id: "123" }
        : params.name === "get_book_detail"
          ? { id: "1", title: "雨" }
          : { items: [{ id: "1" }] };
    return Response.json(
      {
        id,
        jsonrpc: "2.0",
        result: {
          content: [{ type: "text", text: JSON.stringify(data) }],
          structuredContent: data,
        },
      },
      { headers: { "X-MCP-Outcome": "ok" } },
    );
  });
  const env = {
    TOMATO_NOVEL: { fetch },
    AI: { run },
    IP_SALT: "test",
    EVENTS: { writeDataPoint: () => {} },
    EDGE_IP_GUARD: { limit },
    LIMITER: { ...limiterFixture },
    LEDGER: {
      idFromName: () => 1,
      get: () => ({
        fetch: (url: string, init: RequestInit) =>
          ledger.fetch(new Request(url, init)),
      }),
    },
  } as unknown as Env;
  const ledger = new HubLedger({ storage } as DurableObjectState, env);
  async function call(name: string, args: object, id: number | string = 1) {
    const req = new Request(
      "https://mcp.isok.dev/mcp" + (name === "run_code" ? "" : "/tomato-novel"),
      {
        headers: { "MCP-Protocol-Version": "2025-11-25" },
        method: "POST",
        body: JSON.stringify({
          id,
          jsonrpc: "2.0",
          method: "tools/call",
          params: { name, arguments: args },
        }),
      },
    );
    const msg = await (
      await gateway.fetch(req, env, {
        waitUntil: () => {},
      } as unknown as ExecutionContext)
    ).json<any>();
    const tool = [digestTool, digestsTool].find((t) => t.name === name);
    if (tool && msg.result) {
      if (msg.result.isError)
        expect(msg.result).not.toHaveProperty("structuredContent");
      else {
        expect(msg.result.structuredContent).toEqual(
          JSON.parse(msg.result.content[0].text),
        );
        expect(
          ajv.validate(toToolSchema(tool).outputSchema, msg.result.structuredContent),
          JSON.stringify(ajv.errors),
        ).toBe(true);
      }
    }
    return msg;
  }
  const digest = async (id: number | string) =>
    (await call("get_chapter_digest", { item_id: id })).result
      .structuredContent;
  return {
    call,
    digest,
    run,
    cache,
    fetch,
    db,
    storage,
    media: new MediaLedger(storage, env),
  };
}
it("shares only business results across ids and canonicalizes nested arguments", async () => {
  const { cache, call, fetch } = setup();
  expect(canonical({ b: 1, a: { d: undefined, c: 2 } })).toBe(
    '{"a":{"c":2},"b":1}',
  );
  for (const name of ["search_works", "get_book_detail", "resolve_link"]) {
    await call(name, { b: 1, a: 2 });
    expect((await call(name, { a: 2, b: 1 }, "new")).id).toBe("new");
  }
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(
    [...cache.values()].map((v) => v.headers.get("Cache-Control")),
  ).toEqual([150, 900, 21600].map((n) => "public, max-age=" + n));
  for (const v of cache.values())
    expect(await v.json()).not.toHaveProperty("id");
});
it("skips upstream errors, risk controls and empty pages", async () => {
  const { fetch, call, cache } = setup();
  for (const [value, isError, status] of [
    [{ items: [] }, false, "ok"],
    [{ items: [1] }, true, "ok"],
    [{ items: [1] }, false, "busy"],
    [{ code: 429, items: [1] }, false, "ok"],
    [{}, false, "ok"],
  ] as const) {
    fetch.mockResolvedValueOnce(
      Response.json(
        {
          id: 1,
          jsonrpc: "2.0",
          result: {
            isError,
            content: [{ type: "text", text: JSON.stringify(value) }],
          },
        },
        { headers: { "X-MCP-Outcome": status } },
      ),
    );
    await call("search_works", { query: "x" });
  }
  expect(cache.size).toBe(0);
});
it("discovers and generates once, then serves edge and SQLite hits without reservations", async () => {
  expect(search({ query: "get_chapter_digest" }).tools[0].signature).toContain(
    "get_chapter_digest",
  );
  const { run, cache, digest, db, fetch } = setup();
  const first = await digest(123);
  expect(first).toEqual({
    ...plot,
    source: "ai",
    item_id: "123",
    title: "雨",
    cached: false,
  });
  expect(run.mock.calls[0][0]).toBe(models.digest);
  expect(run.mock.calls[0][1]).toMatchObject({
    temperature: 0,
    max_tokens: 320,
    chat_template_kwargs: { enable_thinking: false },
    response_format: { json_schema: { strict: true } },
  });
  const input = run.mock.calls[0][1];
  expect(input.response_format.json_schema.schema.properties.summary).toEqual({
    type: "string",
  });
  const bytes = new TextEncoder().encode(JSON.stringify(input)).length + 256;
  expect(
    db.prepare("SELECT n FROM media_usage WHERE k='digest'").get()?.n,
  ).toBe(Math.ceil((bytes * 5500 + 320 * 36400) / 1e6));
  expect(await digest("123")).toEqual({ ...first, cached: true });
  cache.clear();
  expect(await digest(123)).toEqual({ ...first, cached: true });
  expect(run).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(
    db.prepare("SELECT n FROM media_usage WHERE k LIKE 'digest:%'").get()?.n,
  ).toBe(1);
});
it("rejects length stops and completes short valid summaries with attributed chapter text", async () => {
  const { run, digest, fetch } = setup();
  const summary = "小王出门散步遇雨归家。".repeat(6);
  const ending = "小王坐在窗前，望着雨中的院子。".repeat(3);
  const content = "小王出门。\n下雨了。\n" + ending;
  fetch.mockResolvedValueOnce(
    Response.json(
      {
        id: 1,
        jsonrpc: "2.0",
        result: {
          content: [{ type: "text", text: JSON.stringify({ content }) }],
          structuredContent: { item_id: "7", content, content_decrypted: true },
        },
      },
      { headers: { "X-MCP-Outcome": "ok" } },
    ),
  );
  run
    .mockResolvedValueOnce({
      choices: [
        { finish_reason: "length", message: { content: JSON.stringify(plot) } },
      ],
    })
    .mockResolvedValueOnce({
      response: { ...plot, summary, characters: ["小李"] },
    })
    .mockResolvedValueOnce({
      choices: [
        {
          finish_reason: "stop",
          message: { content: JSON.stringify({ ...plot, summary }) },
        },
      ],
    });
  expect((await digest(7)).source).toBe("fallback");
  expect((await digest(7)).source).toBe("fallback");
  expect(await digest(7)).toMatchObject({
    source: "ai",
    cached: false,
    summary: summary + " 章末原文：" + ending,
  });
  expect((await digest(7)).cached).toBe(true);
});
it("never stores invalid generations or timeout fallbacks; reuses chapter cache", async () => {
  const { run, digest, fetch, db } = setup();
  run
    .mockRejectedValueOnce(new Error("timeout"))
    .mockResolvedValueOnce({ response: { ...plot, extra: true } })
    .mockResolvedValueOnce({ response: { ...plot, summary: "短" } })
    .mockResolvedValueOnce({ response: plot });
  for (let i = 0; i < 3; i++)
    expect(await digest(1)).toMatchObject({
      source: "fallback",
      cached: false,
      key_events: ["小王出门。", "小王归家。"],
    });
  expect(db.prepare("SELECT * FROM digest_cache").all()).toHaveLength(0);
  expect((await digest(1)).source).toBe("ai");
  expect(fetch).toHaveBeenCalledTimes(1);
});
it("falls back before inference at the IP or digest budget cap", async () => {
  const { run, digest, media } = setup();
  for (let i = 1; i <= 10; i++) expect((await digest(i)).source).toBe("ai");
  expect((await digest(11)).source).toBe("fallback");
  expect(run).toHaveBeenCalledTimes(10);
  expect(media.reserveDigest("other", 1500)).toBe(false);
  const other = setup();
  expect(other.media.reserveDigest("x", 1500)).toBe(true);
  expect((await other.digest(12)).source).toBe("fallback");
  const { result } = await other.call("run_code", {
    code: "try{await hub.tomato_novel.get_chapter_digest({item_id:12})}catch{}return 1",
  });
  expect(result.isError).toBe(true);
  expect(result.content[0].text).toContain("429");
  expect(result).not.toHaveProperty("structuredContent");
  expect(other.run).not.toHaveBeenCalled();
});
const batch = "get_chapter_digests";
const ids = ["100001", "100002", "100003", "100004", "100005"];
it("reads all digest hits with one bound SQL query and no reservations", async () => {
  const { digest, call, run, storage, db, fetch } = setup();
  await digest(ids[1]);
  await digest(ids[0]);
  const usage = () => db.prepare("SELECT * FROM media_usage").all();
  const before = usage();
  run.mockClear();
  fetch.mockClear();
  const sql = vi.spyOn(storage.sql, "exec");
  const { result } = await call(batch, {
    item_ids: [100001, ids[1], ids[0]],
    book_id: 123456,
  });
  expect(sql).toHaveBeenCalledTimes(1);
  expect(sql.mock.calls[0]).toEqual([
    expect.stringContaining("k IN (?,?)"),
    expect.stringMatching(/:100001$/),
    expect.stringMatching(/:100002$/),
    expect.any(Number),
  ]);
  expect(result.structuredContent).toMatchObject({
    items: ids
      .slice(0, 2)
      .map((item_id) => ({ item_id, cached: true, source: "ai" })),
    pending_item_ids: [],
    counts: { requested: 2, cached: 2, generated: 0, fallback: 0, pending: 0 },
  });
  expect(run).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  expect(usage()).toEqual(before);
});
it("skips expired digests and applies the limit only to misses", async () => {
  const { call, digest, db, run, fetch } = setup();
  await digest(ids[0]);
  db.exec("UPDATE digest_cache SET expires=0");
  await digest(ids[2]);
  run.mockClear();
  fetch.mockClear();
  const request = async (max_generate: number) =>
    (await call(batch, { item_ids: ids, max_generate })).result
      .structuredContent;
  expect(await request(0)).toMatchObject({
    items: [{ item_id: ids[2], cached: true }],
    pending_item_ids: [ids[0], ids[1], ids[3], ids[4]],
  });
  expect(run).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
  expect(await request(1)).toMatchObject({
    items: [
      { item_id: ids[0], cached: false },
      { item_id: ids[2], cached: true },
    ],
    pending_item_ids: [ids[1], ids[3], ids[4]],
    counts: { requested: 5, cached: 1, generated: 1, fallback: 0, pending: 3 },
  });
  expect(run).toHaveBeenCalledTimes(1);
});
it("runs two generations at once and restores first occurrence order", async () => {
  const { call, run } = setup();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let active = 0,
    peak = 0;
  const finished: number[] = [];
  run.mockImplementation(async () => {
    const n = run.mock.calls.length;
    peak = Math.max(peak, ++active);
    if (n === 1) await gate;
    if (n === 3) release();
    finished.push(n);
    active--;
    return { response: plot };
  });
  const { result } = await call(batch, { item_ids: [100003, ids[1], ...ids] });
  expect(peak).toBe(2);
  expect(finished).toEqual([2, 3, 1]);
  expect(result.structuredContent).toMatchObject({
    items: [ids[2], ids[1], ids[0]].map((item_id) => ({ item_id })),
    pending_item_ids: ids.slice(3),
    counts: { requested: 5, generated: 3 },
  });
});
it.each(["ip", "global", "invalid JSON", "timeout"])(
  "never caches batch fallback: %s",
  async (reason) => {
    const { call, run, db, media, digest } = setup();
    if (reason === "ip") {
      await digest(123);
      db.exec(
        "UPDATE media_usage SET n=10 WHERE k LIKE 'digest:%'; DELETE FROM digest_cache",
      );
      run.mockClear();
    } else if (reason === "global")
      expect(media.reserveDigest("other", 1500)).toBe(true);
    else if (reason === "timeout") run.mockRejectedValue(new Error("timeout"));
    else run.mockResolvedValue({ response: "{" });
    const { result } = await call(batch, { item_ids: ids, max_generate: 5 });
    expect(result.structuredContent).toMatchObject({
      items: ids.map((item_id) => ({
        item_id,
        source: "fallback",
        cached: false,
      })),
      pending_item_ids: [],
      counts: { fallback: 5, generated: 0, cached: 0 },
    });
    expect(run).toHaveBeenCalledTimes(
      ["ip", "global"].includes(reason) ? 0 : 5,
    );
    expect(db.prepare("SELECT * FROM digest_cache").all()).toHaveLength(0);
  },
);
it("rejects invalid batches before deduplication or upstream work", async () => {
  const { call, fetch, storage } = setup();
  const sql = vi.spyOn(storage.sql, "exec");
  for (const args of [
    {},
    ...[
      [],
      Array(21).fill(ids[0]),
      ["12345"],
      ["a123456"],
      ["1".repeat(25)],
      [Number.MAX_SAFE_INTEGER + 1],
    ].map((item_ids) => ({ item_ids })),
    ...[-1, 6, 1.5, "3"].map((max_generate) => ({
      item_ids: ids,
      max_generate,
    })),
  ]) {
    expect((await call(batch, args)).result).toMatchObject({
      isError: true,
      content: [{ text: expect.stringContaining("item_ids") }],
    });
  }
  expect(fetch).not.toHaveBeenCalled();
  expect(sql).not.toHaveBeenCalled();
});
it("accounts for ASR reservations and refunds without touching the 3000 review pool", () => {
  const { media, storage } = setup();
  const budget = new Budget(storage);
  const refunds = Array.from({ length: 91 }, (_, i) =>
    media.reserve("asr", "ip" + i, "v" + i),
  );
  expect(media.reserveDigest("x", 1500)).toBe(false);
  refunds[0]();
  expect(media.reserveDigest("x", 1500)).toBe(true);
  expect(() => media.reserve("asr", "xx", "vv")).toThrow();
  expect(
    budget.reserve("review", {} as Submission, undefined, Date.now(), 3000),
  ).toBe(true);
  expect(budget.reserve("review", {} as Submission)).toBe(false);
});
