import { Ajv2020 } from "ajv/dist/2020.js";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { it, expect, vi, afterEach } from "vitest";
import { wasmCall } from "../../servers/tomato-novel/wasm-core";

vi.mock("../../servers/tomato-novel/wasm-core", () => ({
  wasmCall: vi.fn(),
  initWasm: vi.fn(),
  setSignal: vi.fn(),
  setWasmStorage: vi.fn(),
}));

vi.mock("../../gateway/codemode/wasm", () => ({
  default: Reflect.construct(WebAssembly.Module, [
    readFileSync(
      "node_modules/@jitl/quickjs-wasmfile-release-sync/dist/emscripten-module.wasm",
    ),
  ]),
}));

import worker from "../../servers/tomato-novel";
import { serialize } from "../../servers/tomato-novel/guard";
import { clearWorkerCaches } from "../../servers/tomato-novel/cache";
import gateway, { type Env, HubLedger } from "../../gateway/router";
import { search } from "../../gateway/codemode";
import { originPrice, settings } from "../../shared/policy";
import { TOMATO_LOCAL_TOOLS, TOMATO_PUBLIC_TOOLS, TOMATO_TTL } from "../../shared/tomato";
import { creditDB } from "./credit-fixture";
import toolsCatalog from "../../catalog/tools.json";

const ajv = new Ajv2020({ strict: false });
const te = new TextEncoder();

afterEach(() => {
  vi.unstubAllGlobals();
  vi.mocked(wasmCall).mockReset();
  clearWorkerCaches();
});

it("catalog exposes 34 tomato tools / 58 total with zero Promise<unknown> and universal freshness", () => {
  expect(toolsCatalog).toHaveLength(58);
  const tomato = toolsCatalog.filter((t) => t.service === "tomato-novel");
  expect(tomato).toHaveLength(34);
  for (const t of tomato) {
    expect(TOMATO_TTL).toHaveProperty(t.name);
    expect(t.outputSchema?.type).toBe("object");
    expect((t.outputSchema as any).properties?.freshness).toBeTruthy();
    expect(ajv.compile(t.outputSchema)).toBeTypeOf("function");
  }
  let cursor: string | undefined;
  const allSigs: string[] = [];
  do {
    const page = search({ limit: 50, cursor });
    allSigs.push(...page.tools.map((x) => x.signature));
    cursor = page.nextCursor;
  } while (cursor);
  expect(allSigs).toHaveLength(58);
  expect(allSigs.filter((s) => s.includes("Promise<unknown>"))).toEqual([]);
});

it("enforces hybrid WASM serialize lock: pure TS bypasses saturated queue, WASM branches return 429", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        code: 0,
        data: {
          search_result: [
            {
              chapter_title: "第1章 空屋",
              item_id: "7173216089122439711",
              order_id: 1,
              search_high_light: [{ text: "齐夏打量着屋子。" }],
            },
          ],
          has_more: 0,
          total: 1,
          nextOffset: 1,
          character_groups: [],
          category_list: [{ category_id: 1004, name: "女婿" }],
          highlight_items: [],
          comment: [],
          user_topic: [],
        },
      }),
    ),
  );
  let release!: () => void;
  const hold = new Promise<void>((r) => (release = r));
  const saturated = Array.from({ length: 9 }, () =>
    serialize(new AbortController().signal, () => hold),
  );
  const callWorker = (name: string, args: object) =>
    worker.fetch(
      new Request("https://internal/mcp", {
        method: "POST",
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      }),
      { TOMATO_NOVEL_CONFIG: {} as KVNamespace },
    );
  try {
    // Pure TS tools and pure-TS modes of hybrid tools must succeed despite saturated WASM queue.
    for (const [name, args] of [
      ["search_in_book", { book_id: "7143038691944959011", query: "齐夏" }],
      ["search_characters", { query: "齐夏" }],
      ["get_book_quotes", { book_id: "7143038691944959011" }],
      ["get_book_circle", { book_id: "7143038691944959011" }],
      ["get_categories", { mode: "video" }],
      ["get_hot_search", { mode: "words" }],
      ["get_related_works", { book_id: "7143038691944959011", mode: "reader" }],
    ] as const) {
      const res = await callWorker(name, args);
      expect(res.status, name).toBe(200);
      const body = await res.json<any>();
      expect(body.result?.isError, name).not.toBe(true);
    }
    expect(wasmCall).not.toHaveBeenCalled();

    // Hybrid tools entering WASM branch MUST queue through serialize() and receive 429 when saturated.
    for (const [name, args] of [
      ["get_related_works", { book_id: "7143038691944959011", mode: "related" }],
      ["get_hot_search", { mode: "rank" }],
      ["get_categories", { mode: "default" }],
      ["get_book_detail", { book_id: "7143038691944959011" }],
      ["get_series_detail", { series_id: "123", view: "related" }],
    ] as const) {
      const res = await callWorker(name, args);
      expect(res.status, name).toBe(429);
    }
  } finally {
    release();
    await Promise.allSettled(saturated);
  }
});

it("truncates multi-byte UTF-8 outputs to <= 48 KiB with valid cursors and caches directories in isolate", async () => {
  const bigChapters = Array.from({ length: 40 }, (_, i) => ({
    item_id: String(10000 + i),
    title: "中文长标题".repeat(120),
    volume_name: "第一卷",
  }));
  vi.mocked(wasmCall).mockResolvedValueOnce({
    status: 200,
    json: { data: { book_info: { book_name: "测试" }, item_data_list: bigChapters } },
  });
  const kvWithGet = { get: vi.fn(async () => null), put: vi.fn(), delete: vi.fn() } as unknown as KVNamespace;
  const callWorker = (name: string, args: object) =>
    worker.fetch(
      new Request("https://internal/mcp", {
        method: "POST",
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      }),
      { TOMATO_NOVEL_CONFIG: kvWithGet },
    );

  // First call fetches directory via WASM and clips multi-byte Chinese payload <= 48 KiB UTF-8.
  const r1 = await (await callWorker("get_book_directory", { book_id: "999", offset: 0, limit: 40 })).json<any>();
  const text1 = r1.result.content[0].text;
  expect(te.encode(text1).length).toBeLessThanOrEqual(48 * 1024);
  expect(r1.result.structuredContent.truncated).toBe(true);
  expect(r1.result.structuredContent.has_more).toBe(true);
  expect(r1.result.structuredContent.next_offset).toBe(r1.result.structuredContent.chapters.length);

  // Second call (outline view on same book_id) hits isolate cache — wasmCall still called only once!
  const r2 = await (await callWorker("get_book_directory", { book_id: "999", view: "outline" })).json<any>();
  expect(r2.result.structuredContent.volumes).toHaveLength(1);
  expect(wasmCall).toHaveBeenCalledTimes(1);
});

it("handles >16k segmented digest merge for 1 chapter credit, isolates batch read failures, and stamps edge freshness", async () => {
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

  const longPart1 = "齐夏在空屋里观察四周的线索。".repeat(1200); // ~16,800 chars
  const longPart2 = "山羊头揭露了第一场游戏的规则。".repeat(600); // ~9,000 chars
  const totalLong = longPart1.length + longPart2.length;

  const aiPlot = {
    summary:
      "齐夏在封闭空屋中冷静观察墙面结构与人数异常，察觉十人中必有非参与者并持续推演脱离线索；山羊头面具男随后现身揭露第一场死亡游戏的残酷规则，当众立威击溃众人防线，团队陷入高度紧张的对峙与求生危机之中。",
    key_events: ["齐夏观察空屋线索", "山羊头揭露游戏规则"],
    characters: ["齐夏", "山羊头"],
    cliffhanger: "第一场游戏该如何破局？",
  };
  const run = vi.fn(async (_model: string, input: any) => {
    const userMsg = String(input?.messages?.[1]?.content ?? "");
    const chars = ["齐夏", "山羊头"].filter((c) => userMsg.includes(c));
    return {
      choices: [
        {
          finish_reason: "stop",
          message: { content: JSON.stringify({ ...aiPlot, characters: chars }) },
        },
      ],
    };
  });

  const backendFetch = vi.fn(async (req: Request) => {
    const { id, params } = await req.json<any>();
    const { name, arguments: a } = params;
    if (name === "get_audio_source") {
      const data = {
        book_id: "1",
        item_id: "2",
        tone_id: "0",
        available: true,
        url: "https://example.invalid/a.mp3",
        freshness: { cached: false, age_sec: 0, ttl_sec: 0, fetched_at: "2026-12-23T00:00:00.000Z" },
      };
      return Response.json(
        { id, jsonrpc: "2.0", result: { content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data } },
        { headers: { "X-MCP-Outcome": "ok" } },
      );
    }
    if (name === "search_in_book") {
      const data = {
        book_id: "1",
        query: "齐夏",
        view: "chapters",
        total_hits: 1,
        offset: 0,
        returned: 1,
        has_more: false,
        next_offset: null,
        chapters: [{ item_id: "100001", hit_count: 1, snippets: ["齐夏"] }],
        freshness: { cached: false, age_sec: 0, ttl_sec: 900, fetched_at: "2026-12-23T00:00:00.000Z" },
      };
      return Response.json(
        { id, jsonrpc: "2.0", result: { content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data } },
        { headers: { "X-MCP-Outcome": "ok" } },
      );
    }
    // get_chapter_content
    if (a.item_id === "900002") {
      return Response.json(
        {
          id,
          jsonrpc: "2.0",
          result: {
            isError: true,
            content: [{ type: "text", text: JSON.stringify({ code: "upstream_error", message: "boom", retryable: true, next_action: "retry" }) }],
          },
        },
        { headers: { "X-MCP-Outcome": "tool_error" } },
      );
    }
    const isLong = a.item_id === "900001";
    const data = isLong
      ? a.offset === 0
        ? {
            item_id: "900001",
            title: "超长章",
            content_decrypted: true,
            content: longPart1.slice(0, 16000),
            has_more: true,
            next_offset: 16000,
            total_chars: totalLong,
          }
        : {
            item_id: "900001",
            title: "超长章",
            content_decrypted: true,
            content: longPart2,
            has_more: false,
            next_offset: null,
            total_chars: totalLong,
          }
      : {
          item_id: a.item_id,
          title: "普通章",
          content_decrypted: true,
          content: "齐夏与山羊头在空屋里对峙。",
          has_more: false,
          next_offset: null,
          total_chars: 13,
        };
    return Response.json(
      { id, jsonrpc: "2.0", result: { content: [{ type: "text", text: JSON.stringify(data) }], structuredContent: data } },
      { headers: { "X-MCP-Outcome": "ok" } },
    );
  });

  const ledger = new HubLedger({ storage } as DurableObjectState);
  const creditsDb = creditDB(500);
  const usedCredits = async () =>
    (
      await creditsDb
        .prepare("SELECT COALESCE(SUM(used), 0) AS total FROM ip_windows")
        .all<{ total: number }>()
    ).results[0].total;
  const env = {
    TOMATO_NOVEL: { fetch: backendFetch },
    AI: { run },
    IP_SALT: "test",
    EVENTS: { writeDataPoint: () => {} },
    EDGE_IP_GUARD: { limit: async () => ({ success: true }) },
    DB: creditsDb,
    LEDGER: {
      idFromName: () => 1,
      get: () => ({ fetch: (u: string, init: RequestInit) => ledger.fetch(new Request(u, init)) }),
    },
  } as unknown as Env;

  async function callGw(name: string, args: object, ip = "198.51.100.1") {
    const res = await gateway.fetch(
      new Request("https://mcp.isok.dev/mcp/tomato-novel", {
        method: "POST",
        headers: { "MCP-Protocol-Version": "2025-11-25", "CF-Connecting-IP": ip },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
      }),
      env,
      { waitUntil: () => {} } as unknown as ExecutionContext,
    );
    return { res, body: await res.json<any>() };
  }

  // 1. get_audio_source is never cached (ttl_sec: 0)
  await callGw("get_audio_source", { book_id: "1", item_id: "2" });
  expect(cache.size).toBe(0);
  expect(await usedCredits()).toBe(10); // WASM tool: 10 credits

  // 2. Pure TS tool search_in_book caches on miss (5 credits) and dynamically stamps freshness.cached=true on hit (1 credit)
  const missRes = await callGw("search_in_book", { book_id: "1", query: "齐夏" }, "198.51.100.2");
  expect(missRes.res.headers.get("X-MCP-Cache")).toBe("miss");
  expect(await usedCredits()).toBe(15); // +5 credits (pure-TS direct)
  expect(missRes.body.result.structuredContent.freshness.cached).toBe(false);

  const hitRes = await callGw("search_in_book", { book_id: "1", query: "齐夏" }, "198.51.100.2");
  expect(hitRes.res.headers.get("X-MCP-Cache")).toBe("hit");
  expect(await usedCredits()).toBe(16); // +1 credit (edge hit)
  expect(hitRes.body.result.structuredContent.freshness.cached).toBe(true);
  expect(hitRes.body.result.structuredContent.freshness.age_sec).toBeGreaterThanOrEqual(0);
  expect(JSON.parse(hitRes.body.result.content[0].text)).toEqual(hitRes.body.result.structuredContent);

  // 3. >16k long chapter uses 2 chunks + 1 merge (3 AI calls), coverage="full", charged ONLY 1 chapter (5 + 100 = 105 credits!)
  const beforeLong = await usedCredits();
  const longRes = await callGw("get_chapter_digest", { item_id: "900001" }, "198.51.100.3");
  expect(longRes.body.result.structuredContent).toMatchObject({
    item_id: "900001",
    source: "ai",
    coverage: "full",
    cached: false,
  });
  expect(run).toHaveBeenCalledTimes(3); // 2 chunk extractions + 1 merge
  expect((await usedCredits()) - beforeLong).toBe(105); // 5 base + 100 (1 chapter, NOT 205/305)

  // 4. Batch get_chapter_digests isolates failing chapter 900002 without aborting 900003 or charging AI fee for 900002
  run.mockClear();
  const beforeBatch = await usedCredits();
  const batchRes = await callGw(
    "get_chapter_digests",
    { item_ids: ["900002", "900003"], max_generate: 5 },
    "198.51.100.4",
  );
  expect(batchRes.body.result.isError).not.toBe(true);
  expect(batchRes.body.result.structuredContent).toMatchObject({
    items: [{ item_id: "900003", source: "ai", coverage: "full", cached: false }],
    failed_items: [{ item_id: "900002", code: "upstream_error", retryable: true }],
    counts: { requested: 2, cached: 0, generated: 1, fallback: 0, failed: 1, pending: 0 },
  });
  expect(run).toHaveBeenCalledTimes(1);
  expect((await usedCredits()) - beforeBatch).toBe(105); // 5 base + 100 (failed chapter not charged!)
});

it("prices tomato tools accurately across local (1), pure-TS public (5), WASM (10), and admin overrides", () => {
  const cfg = settings.parse({});
  for (const name of TOMATO_LOCAL_TOOLS) {
    expect(originPrice(cfg, "tomato-novel", name)).toBe(1);
  }
  for (const name of TOMATO_PUBLIC_TOOLS) {
    expect(originPrice(cfg, "tomato-novel", name)).toBe(5);
  }
  expect(originPrice(cfg, "tomato-novel", "search_works")).toBe(10);
  expect(originPrice(cfg, "tomato-novel", "get_series_comments")).toBe(10);
  const overridden = settings.parse({ overrides: { search_in_book: 12 } });
  expect(originPrice(overridden, "tomato-novel", "search_in_book")).toBe(12);
});
