import { Ajv2020 } from "ajv/dist/2020.js";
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
import gateway, { type Env } from "../../gateway/router";
import { search } from "../../gateway/codemode";
import { fixture, auth } from "./db";
import { TOMATO_TTL } from "../../shared/tomato";
import toolsCatalog from "../../catalog/tools.json";

const ajv = new Ajv2020({ strict: false });
const te = new TextEncoder();

afterEach(() => {
  vi.unstubAllGlobals();
  vi.mocked(wasmCall).mockReset();
  clearWorkerCaches();
});

it("catalog exposes 34 tomato tools / 91 total with zero Promise<unknown> and universal freshness", () => {
  expect(toolsCatalog).toHaveLength(91);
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
    allSigs.push(...page.items.map((x) => x.signature));
    cursor = page.next_cursor ?? undefined;
  } while (cursor);
  expect(allSigs).toHaveLength(91);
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
      ["list_categories", { mode: "video" }],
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
      [
        "get_related_works",
        { book_id: "7143038691944959011", mode: "related" },
      ],
      ["get_hot_search", { mode: "rank" }],
      ["list_categories", { mode: "default" }],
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
    json: {
      data: { book_info: { book_name: "测试" }, item_data_list: bigChapters },
    },
  });
  const kvWithGet = {
    get: vi.fn(async () => null),
    put: vi.fn(),
    delete: vi.fn(),
  } as unknown as KVNamespace;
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
  const r1 = await (
    await callWorker("get_book_directory", {
      book_id: "999",
      offset: 0,
      limit: 40,
    })
  ).json<any>();
  const text1 = r1.result.content[0].text;
  expect(te.encode(text1).length).toBeLessThanOrEqual(48 * 1024);
  expect(r1.result.structuredContent.truncated).toBe(true);
  expect(r1.result.structuredContent.has_more).toBe(true);
  expect(r1.result.structuredContent.next_offset).toBe(
    r1.result.structuredContent.items.length,
  );

  // Second call (outline view on same book_id) hits isolate cache — wasmCall still called only once!
  const r2 = await (
    await callWorker("get_book_directory", { book_id: "999", view: "outline" })
  ).json<any>();
  expect(r2.result.structuredContent.items).toHaveLength(1);
  expect(wasmCall).toHaveBeenCalledTimes(1);
});

it("handles >16k segmented digest merge, isolates batch read failures, and stamps edge freshness", async () => {
  const cache = new Map<string, Response>();
  vi.stubGlobal("caches", {
    default: {
      match: async (k: string) => cache.get(k)?.clone(),
      put: async (k: string, v: Response) => cache.set(k, v),
    },
  });

  const longPart1 =
    "回响能力与终焉之地规则。".repeat(2) +
    "齐夏在空屋里观察四周的线索。".repeat(1200); // ~16,800 chars
  const longPart2 = "山羊头揭露了第一场游戏的规则。".repeat(600); // ~9,000 chars
  const totalLong = longPart1.length + longPart2.length;

  const aiPlot = {
    summary:
      "齐夏在封闭空屋中冷静观察墙面结构与人数异常，察觉十人中必有非参与者并持续推演脱离线索；山羊头面具男随后现身揭露第一场死亡游戏的残酷规则，当众立威击溃众人防线，团队陷入高度紧张的对峙与求生危机之中。",
    key_events: ["齐夏观察空屋线索", "山羊头揭露游戏规则"],
    characters: ["齐夏", "山羊头"],
    terms: [
      { name: "终焉之地", note: "众人被卷入的封闭异空间" },
      { name: "回响能力", note: "游戏中提及的特殊能力设定" },
    ],
    cliffhanger: "第一场游戏该如何破局？",
  };
  const run = vi.fn(async (_model: string, input: any) => {
    const userMsg = String(input?.messages?.[1]?.content ?? "");
    const chars = ["齐夏", "山羊头"].filter((c) => userMsg.includes(c));
    const terms = aiPlot.terms.filter((t) => userMsg.includes(t.name));
    if (userMsg.includes("分段摘要")) {
      terms.push({ name: "虚构阵法", note: "不应通过校验的幻觉词" });
    }
    return {
      choices: [
        {
          finish_reason: "stop",
          message: {
            content: JSON.stringify({ ...aiPlot, characters: chars, terms }),
          },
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
        freshness: {
          cached: false,
          age_sec: 0,
          ttl_sec: 0,
          fetched_at: "2026-12-23T00:00:00.000Z",
        },
      };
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
        items: [{ item_id: "100001", hit_count: 1, snippets: ["齐夏"] }],
        freshness: {
          cached: false,
          age_sec: 0,
          ttl_sec: 900,
          fetched_at: "2026-12-23T00:00:00.000Z",
        },
      };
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
    }
    // get_chapter_content
    if (a.item_id === "900002") {
      return Response.json(
        {
          id,
          jsonrpc: "2.0",
          result: {
            isError: true,
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  code: "REQUEST_FAILED",
                  message: "boom",
                  retryable: true,
                  next_action: "retry",
                }),
              },
            ],
          },
        },
        { headers: { "X-MCP-Outcome": "tool_error" } },
      );
    }
    const isLong = a.item_id === "900001";
    const data =
      a.item_id === "900005"
        ? {
            item_id: a.item_id,
            content_decrypted: true,
            content: a.offset === 47500 ? "山羊头出现了。" : "齐夏来到空屋。",
            has_more: a.offset !== 47500,
            next_offset: a.offset + 12000,
            total_chars: 50000,
          }
        : isLong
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
    TOMATO_NOVEL: { fetch: backendFetch },
    AI: { run },
    DB: fixture().DB,
  } as unknown as Env;

  async function callGw(name: string, args: object, ip = "198.51.100.1") {
    const res = await gateway.fetch(
      new Request("https://mcp.isok.dev/mcp/tomato-novel", {
        method: "POST",
        headers: {
          "MCP-Protocol-Version": "2025-11-25",
          ...auth,
          "CF-Connecting-IP": ip,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      }),
      env,
      { waitUntil: () => {} } as unknown as ExecutionContext,
    );
    return { res, body: await res.json<any>() };
  }

  // 1. get_audio_source is never cached (ttl_sec: 0)
  await callGw("get_audio_source", { book_id: "1", item_id: "2" });
  expect(cache.size).toBe(0);
  const missRes = await callGw(
    "search_in_book",
    { book_id: "1", query: "齐夏" },
    "198.51.100.2",
  );
  expect(missRes.res.headers.get("X-MCP-Cache")).toBe("miss");
  expect(missRes.body.result.structuredContent.freshness.cached).toBe(false);

  const hitRes = await callGw(
    "search_in_book",
    { book_id: "1", query: "齐夏" },
    "198.51.100.2",
  );
  expect(hitRes.res.headers.get("X-MCP-Cache")).toBe("hit");
  expect(hitRes.body.result.structuredContent.freshness.cached).toBe(true);
  expect(
    hitRes.body.result.structuredContent.freshness.age_sec,
  ).toBeGreaterThanOrEqual(0);
  expect(JSON.parse(hitRes.body.result.content[0].text)).toEqual(
    hitRes.body.result.structuredContent,
  );
  const longRes = await callGw(
    "get_chapter_digest",
    { item_id: "900001" },
    "198.51.100.3",
  );
  expect(longRes.body.result.structuredContent).toMatchObject({
    item_id: "900001",
    source: "ai",
    coverage: "full",
    cached: false,
    terms: aiPlot.terms,
  });
  expect(run).toHaveBeenCalledTimes(3); // 2 chunk extractions + 1 merge

  run.mockClear();
  const sampled = await callGw(
    "get_chapter_digest",
    { item_id: "900005" },
    "198.51.100.5",
  );
  expect(sampled.body.result.structuredContent).toMatchObject({
    coverage: "sampled",
    source: "ai",
  });
  expect(run).toHaveBeenCalledTimes(1);
  expect(JSON.parse(run.mock.calls[0][1].messages[1].content).正文).toEqual({
    开头: "齐夏来到空屋。",
    结尾: "山羊头出现了。",
  });
  run.mockClear();
  const batchRes = await callGw(
    "get_chapter_digests",
    { item_ids: ["900002", "900003"], max_generate: 5 },
    "198.51.100.4",
  );
  expect(batchRes.body.result.isError).not.toBe(true);
  expect(batchRes.body.result.structuredContent).toMatchObject({
    items: [
      { item_id: "900003", source: "ai", coverage: "full", cached: false },
    ],
    failed_items: [
      { item_id: "900002", code: "REQUEST_FAILED", retryable: true },
    ],
    counts: {
      requested: 2,
      cached: 0,
      generated: 1,
      fallback: 0,
      failed: 1,
      pending: 0,
    },
  });
  expect(run).toHaveBeenCalledTimes(1);
});

it("P1-3: isolates fetch transport errors, malformed JSON, and mid-chapter 503 into failed_items without downgrading to sampled", async () => {
  const cache = new Map<string, Response>();
  vi.stubGlobal("caches", {
    default: {
      match: async (k: string) => cache.get(k)?.clone(),
      put: async (k: string, v: Response) => cache.set(k, v),
    },
  });

  const validPlot = {
    summary:
      "齐夏在封闭空屋中冷静观察墙面结构与人数异常，察觉十人中必有非参与者并持续推演脱离线索；山羊头面具男随后现身揭露第一场死亡游戏的残酷规则，当众立威击溃众人防线，众人陷入紧张对峙之中。",
    key_events: ["齐夏观察空屋线索", "山羊头揭露游戏规则"],
    characters: ["齐夏", "山羊头"],
    terms: [],
    cliffhanger: "第一场游戏该如何破局？",
  };
  const run = vi.fn(async () => ({
    choices: [
      {
        finish_reason: "stop",
        message: { content: JSON.stringify(validPlot) },
      },
    ],
  }));

  const backendFetch = vi.fn(async (req: Request) => {
    const { id, params } = await req.json<any>();
    const a = params.arguments;
    if (a.item_id === "940001") {
      throw new Error("ECONNRESET transport error");
    }
    if (a.item_id === "940002") {
      return new Response("<html>not json</html>", { status: 200 });
    }
    if (a.item_id === "940003") {
      if (a.offset === 0) {
        const page1 = {
          item_id: "940003",
          title: "第二页失败章",
          content_decrypted: true,
          content: "齐夏在空屋里观察四周的线索。".repeat(1200).slice(0, 16000),
          has_more: true,
          next_offset: 16000,
          total_chars: 26000,
        };
        return Response.json(
          {
            id,
            jsonrpc: "2.0",
            result: {
              content: [{ type: "text", text: JSON.stringify(page1) }],
              structuredContent: page1,
            },
          },
          { headers: { "X-MCP-Outcome": "ok" } },
        );
      }
      return new Response("Service Unavailable", { status: 503 });
    }
    const okData = {
      item_id: a.item_id,
      title: "正常章",
      content_decrypted: true,
      content: "齐夏与山羊头在空屋里对峙。",
      has_more: false,
      next_offset: null,
      total_chars: 13,
    };
    return Response.json(
      {
        id,
        jsonrpc: "2.0",
        result: {
          content: [{ type: "text", text: JSON.stringify(okData) }],
          structuredContent: okData,
        },
      },
      { headers: { "X-MCP-Outcome": "ok" } },
    );
  });

  const env = {
    TOMATO_NOVEL: { fetch: backendFetch },
    AI: { run },
    DB: fixture().DB,
  } as unknown as Env;

  const res = await gateway.fetch(
    new Request("https://mcp.isok.dev/mcp/tomato-novel", {
      method: "POST",
      headers: {
        "MCP-Protocol-Version": "2025-11-25",
        ...auth,
        "CF-Connecting-IP": "198.51.100.31",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "get_chapter_digests",
          arguments: {
            item_ids: ["940001", "940002", "940003", "940004"],
            max_generate: 5,
          },
        },
      }),
    }),
    env,
    { waitUntil: () => {} } as unknown as ExecutionContext,
  );
  expect(res.status).toBe(200);
  const body = await res.json<any>();
  expect(body.result.isError).not.toBe(true);
  expect(body.result.structuredContent).toMatchObject({
    items: [
      { item_id: "940004", source: "ai", coverage: "full", cached: false },
    ],
    counts: {
      requested: 4,
      cached: 0,
      generated: 1,
      fallback: 0,
      failed: 3,
      pending: 0,
    },
  });
  expect(body.result.structuredContent.failed_items).toEqual([
    { item_id: "940001", code: "REQUEST_FAILED", retryable: true },
    { item_id: "940002", code: "INVALID_RESPONSE", retryable: true },
    { item_id: "940003", code: "REQUEST_FAILED", retryable: true },
  ]);
  expect(run).toHaveBeenCalledTimes(1);
});

it("P1-4: updates returned and drops skipping opaque cursors across all primary arrays on 48 KiB truncation", async () => {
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

  // 4a. Cursor-paginated get_series_comments (comments / replies / danmaku)
  for (const [mode, field, rawKey, extraArgs] of [
    ["comments", "comments", "comments", {}],
    ["replies", "replies", "replies", { comment_id: "1001" }],
    ["danmaku", "danmaku", "danmaku_list", { vid: "v1001" }],
  ] as const) {
    const bigItems = Array.from({ length: 120 }, (_, i) => ({
      id: String(5000 + i),
      text: "超长中文评论内容用于触发截断".repeat(12),
      user_name: "读者" + i,
      offset_time: i * 1000,
    }));
    vi.mocked(wasmCall).mockResolvedValueOnce({
      status: 200,
      json: {
        code: 0,
        data: {
          [rawKey]: bigItems,
          has_more: true,
          next_cursor: "cursor_next_page",
          total: 200,
        },
      },
    });
    const res = await (
      await callWorker("get_series_comments", {
        series_id: "123456",
        mode,
        ...extraArgs,
      })
    ).json<any>();
    const sc = res.result.structuredContent;
    expect(
      te.encode(res.result.content[0].text).length,
      mode,
    ).toBeLessThanOrEqual(48 * 1024);
    expect(sc.truncated, mode).toBe(true);
    expect(sc.returned, mode).toBe(sc.items.length);
    expect(sc.items.length, mode).toBeLessThan(120);
    expect(sc.next_cursor, mode).toBeNull();
    expect(sc.has_more, mode).toBe(true);
    expect(sc.message, mode).toBeTruthy();
    const schema = toolsCatalog.find(
      (t) => t.name === "get_series_comments",
    )!.outputSchema;
    expect(ajv.validate(schema, sc), JSON.stringify(ajv.errors)).toBe(true);
  }

  // 4b. Cursor-paginated search_characters (groups)
  const bigGroups = Array.from({ length: 120 }, (_, i) => ({
    book_id: String(7100000 + i),
    book_name: "长书名测试角色分组".repeat(12),
    characters: [
      {
        user_info: {
          base_info: {
            user_id: String(8100000 + i),
            user_name: "齐夏" + i,
            user_avatar: "https://example.invalid/" + "a".repeat(180),
          },
        },
        user_stat: { extra: { discussion_count: 1000 + i } },
      },
    ],
  }));
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        code: 0,
        data: {
          character_groups: bigGroups,
          has_more: true,
          next_cursor: "char_cur_2",
          total: 100,
        },
      }),
    ),
  );
  const charRes = await (
    await callWorker("search_characters", { query: "齐夏", limit: 30 })
  ).json<any>();
  const charSc = charRes.result.structuredContent;
  expect(te.encode(charRes.result.content[0].text).length).toBeLessThanOrEqual(
    48 * 1024,
  );
  expect(charSc.truncated).toBe(true);
  expect(charSc.returned).toBe(charSc.items.length);
  expect(charSc.items.length).toBeLessThan(120);
  expect(charSc.next_cursor).toBeNull();
  expect(charSc.has_more).toBe(true);
  expect(
    ajv.validate(
      toolsCatalog.find((t) => t.name === "search_characters")!.outputSchema,
      charSc,
    ),
  ).toBe(true);

  // 4c. Offset-paginated get_series_detail (related_series & related_books)
  const bigRelated = Array.from({ length: 50 }, (_, i) => ({
    series_id: String(6100000 + i),
    book_id: String(6100000 + i),
    book_name: "超长关联作品标题测试内容".repeat(16),
    abstract: "超长简介文本用于触发四十八千字节截断测试".repeat(25),
    author: "测试作者超长笔名".repeat(12),
    thumb_url: "https://example.invalid/cover/" + "x".repeat(300),
    category: "悬疑脑洞无限流".repeat(12),
  }));
  vi.mocked(wasmCall).mockResolvedValueOnce({
    status: 200,
    json: { code: 0, data: { series_list: bigRelated } },
  });
  const relRes = await (
    await callWorker("get_series_detail", {
      series_id: "123456",
      view: "related",
      offset: 0,
      limit: 50,
    })
  ).json<any>();
  const relSc = relRes.result.structuredContent;
  expect(te.encode(relRes.result.content[0].text).length).toBeLessThanOrEqual(
    48 * 1024,
  );
  expect(relSc.truncated).toBe(true);
  expect(relSc.returned).toBe(relSc.items.length);
  expect(relSc.items.length).toBeLessThan(50);
  expect(relSc.has_more).toBe(true);
  expect(relSc.next_offset).toBe(relSc.items.length);

  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({ code: 0, data: { book_info: bigRelated } }),
    ),
  );
  const relBooksRes = await (
    await callWorker("get_series_detail", {
      series_id: "123456",
      view: "related_books",
      offset: 0,
      limit: 50,
    })
  ).json<any>();
  const relBooksSc = relBooksRes.result.structuredContent;
  expect(
    te.encode(relBooksRes.result.content[0].text).length,
  ).toBeLessThanOrEqual(48 * 1024);
  expect(relBooksSc.truncated).toBe(true);
  expect(relBooksSc.returned).toBe(relBooksSc.items.length);
  expect(relBooksSc.items.length).toBeLessThan(50);
  expect(relBooksSc.has_more).toBe(true);
  expect(relBooksSc.next_offset).toBe(relBooksSc.items.length);
});

it("P1-5: paginates audio_danmaku within current time window using offset and only emits next_start_time at window end", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json({
        code: 0,
        data: {
          has_more: true,
          cur_end_time: 20000,
          next_start_time: 20000,
          comments: [
            { comment_id: "d1", text: "弹幕1", start_time: 1000 },
            { comment_id: "d2", text: "弹幕2", start_time: 2000 },
            { comment_id: "d3", text: "弹幕3", start_time: 3000 },
            { comment_id: "d4", text: "弹幕4", start_time: 4000 },
            { comment_id: "d5", text: "弹幕5", start_time: 5000 },
          ],
        },
      }),
    ),
  );
  const callAudio = async (offset: number) =>
    (
      await worker.fetch(
        new Request("https://internal/mcp", {
          method: "POST",
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: {
              name: "get_media_comments",
              arguments: {
                book_id: "7143038691944959011",
                item_id: "7173216089122439711",
                kind: "audio_danmaku",
                offset,
                limit: 2,
                start_time: 0,
              },
            },
          }),
        }),
        { TOMATO_NOVEL_CONFIG: {} as KVNamespace },
      )
    ).json<any>();

  const schema = toolsCatalog.find(
    (t) => t.name === "get_media_comments",
  )!.outputSchema;

  const p1 = (await callAudio(0)).result.structuredContent;
  expect(p1).toMatchObject({
    total: 5,
    offset: 0,
    returned: 2,
    has_more: true,
    next_offset: 2,
    next_start_time: null,
  });
  expect(p1.items.map((d: any) => d.id)).toEqual(["d1", "d2"]);
  expect(ajv.validate(schema, p1)).toBe(true);

  const p2 = (await callAudio(2)).result.structuredContent;
  expect(p2).toMatchObject({
    offset: 2,
    returned: 2,
    has_more: true,
    next_offset: 4,
    next_start_time: null,
  });
  expect(p2.items.map((d: any) => d.id)).toEqual(["d3", "d4"]);

  const p3 = (await callAudio(4)).result.structuredContent;
  expect(p3).toMatchObject({
    offset: 4,
    returned: 1,
    has_more: true,
    next_offset: null,
    next_start_time: 20000,
  });
  expect(p3.items.map((d: any) => d.id)).toEqual(["d5"]);
  expect(ajv.validate(schema, p3)).toBe(true);
});

it("P1-6: computes desc-order offset and next_offset accurately for located directory windows", async () => {
  const tenChapters = Array.from({ length: 10 }, (_, i) => ({
    item_id: String(20001 + i),
    title: `第${i + 1}章`,
    volume_name: "第一卷",
  }));
  vi.mocked(wasmCall).mockResolvedValue({
    status: 200,
    json: {
      data: {
        book_info: { book_name: "倒序测试" },
        item_data_list: tenChapters,
      },
    },
  });
  const callDir = async (args: object) =>
    (
      await worker.fetch(
        new Request("https://internal/mcp", {
          method: "POST",
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: {
              name: "get_book_directory",
              arguments: { book_id: "888888", ...args },
            },
          }),
        }),
        { TOMATO_NOVEL_CONFIG: {} as KVNamespace },
      )
    ).json<any>();

  // Locate index 8 with around=1 in desc order -> chapters [9, 8, 7], desc offset=1, next_offset=4
  const located = (await callDir({ order: "desc", index: 8, around: 1 })).result
    .structuredContent;
  expect(located.items.map((c: any) => c.index)).toEqual([9, 8, 7]);
  expect(located).toMatchObject({
    order: "desc",
    offset: 1,
    returned: 3,
    has_more: true,
    next_offset: 4,
    matched_index: 8,
  });

  // Following next_offset=4 in desc order yields [6, 5, 4] seamlessly with no gap/overlap.
  const nextPage = (
    await callDir({ order: "desc", offset: located.next_offset, limit: 3 })
  ).result.structuredContent;
  expect(nextPage.items.map((c: any) => c.index)).toEqual([6, 5, 4]);
  expect(nextPage).toMatchObject({
    offset: 4,
    returned: 3,
    has_more: true,
    next_offset: 7,
  });

  // Locating near chapter 1 in desc order ends cleanly (has_more=false, next_offset=null).
  const bottom = (await callDir({ order: "desc", index: 1, around: 1 })).result
    .structuredContent;
  expect(bottom.items.map((c: any) => c.index)).toEqual([2, 1]);
  expect(bottom).toMatchObject({
    offset: 8,
    returned: 2,
    has_more: false,
    next_offset: null,
  });
});

it("P1-7: caches valid get_audiobook_voices(view=detail) for 900s while rejecting empty detail shells", async () => {
  const cache = new Map<string, Response>();
  vi.stubGlobal("caches", {
    default: {
      match: async (k: string) => cache.get(k)?.clone(),
      put: async (k: string, v: Response) => cache.set(k, v),
    },
  });

  let returnValid = false;
  const backendFetch = vi.fn(async (req: Request) => {
    const { id } = await req.json<any>();
    const data = returnValid
      ? {
          book_id: "7143038691944959011",
          view: "detail",
          tts_tones: [],
          audio_tones: [],
          offline_tts_tones: [],
          audio_detail: {
            book_id: "7143038691944959011",
            title: "十日终焉",
            author: "杀虫队队员",
            duration_seconds: 36000,
            tone_ids: ["101"],
          },
          freshness: {
            cached: false,
            age_sec: 0,
            ttl_sec: 900,
            fetched_at: "2026-12-23T00:00:00.000Z",
          },
        }
      : {
          book_id: "7143038691944959011",
          view: "detail",
          tts_tones: [],
          audio_tones: [],
          offline_tts_tones: [],
          audio_detail: { book_id: "7143038691944959011" },
          freshness: {
            cached: false,
            age_sec: 0,
            ttl_sec: 900,
            fetched_at: "2026-12-23T00:00:00.000Z",
          },
        };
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
    TOMATO_NOVEL: { fetch: backendFetch },
    DB: fixture().DB,
  } as unknown as Env;

  async function callTones(ip: string) {
    const res = await gateway.fetch(
      new Request("https://mcp.isok.dev/mcp/tomato-novel", {
        method: "POST",
        headers: {
          "MCP-Protocol-Version": "2025-11-25",
          ...auth,
          "CF-Connecting-IP": ip,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "get_audiobook_voices",
            arguments: { book_id: "7143038691944959011", view: "detail" },
          },
        }),
      }),
      env,
      { waitUntil: () => {} } as unknown as ExecutionContext,
    );
    return { res, body: await res.json<any>() };
  }

  // Empty ID-only audio_detail must NOT enter Edge Cache.
  await callTones("198.51.100.41");
  expect(cache.size).toBe(0);
  returnValid = true;
  const miss = await callTones("198.51.100.42");
  expect(miss.res.headers.get("X-MCP-Cache")).toBe("miss");
  expect(cache.size).toBe(1);
  expect([...cache.values()][0].headers.get("Cache-Control")).toBe(
    "public, max-age=900",
  );

  const hit = await callTones("198.51.100.42");
  expect(hit.res.headers.get("X-MCP-Cache")).toBe("hit");
  expect(hit.body.result.structuredContent.freshness.cached).toBe(true);
  expect(backendFetch).toHaveBeenCalledTimes(2);
});

it("search_in_book: marks exact_match, stably pins exact hits in-page, and bounds multi-page exact=true scan", async () => {
  const { normalizeInBookSearch } =
    await import("../../servers/tomato-novel/public-normalize");
  const { tools } = await import("../../servers/tomato-novel/tools");
  const tool = tools.find((t) => t.name === "search_in_book")!;

  const makePage = (
    items: Array<{
      item_id: string;
      title: string;
      order_id: number;
      snippets: string[];
    }>,
    hasMore: number,
    nextOffset: number | null,
    total = 30,
  ) => ({
    code: 0,
    data: {
      total,
      has_more: hasMore,
      nextOffset,
      search_result: items.map((ch) => ({
        item_id: ch.item_id,
        chapter_title: ch.title,
        order_id: ch.order_id,
        search_high_light: ch.snippets.map((text, idx) => ({
          text,
          content_highlight_list: [
            { content_redirect_position: { startParaId: idx } },
          ],
        })),
      })),
    },
  });

  // 1. Default in-page pinning (chapters & snippets), stripping highlight tags, stable relative order.
  const mixed = makePage(
    [
      {
        item_id: "1",
        title: "细胞壁结构",
        order_id: 1,
        snippets: ["观察细胞壁<em>结构</em>"],
      },
      {
        item_id: "2",
        title: "钢结构",
        order_id: 2,
        snippets: ["分析钢<em>结构</em>强度"],
      },
      {
        item_id: "3",
        title: "精细结构常数跳变",
        order_id: 3,
        snippets: [
          "这里的<em>结构</em>异常",
          "提到<em>精细</em><em>结构</em>常数变化",
        ],
      },
      {
        item_id: "4",
        title: "普通章",
        order_id: 4,
        snippets: ["另一个<em>精细结构常数</em>样本"],
      },
    ],
    1,
    4,
  );
  const chOut = normalizeInBookSearch(mixed, {
    book_id: "100",
    query: "精细结构常数",
    offset: 0,
    count: 10,
    view: "chapters",
  }) as any;
  expect(chOut.chapters.map((c: any) => [c.item_id, c.exact_match])).toEqual([
    ["3", true],
    ["4", true],
    ["1", false],
    ["2", false],
  ]);
  expect(chOut.chapters[0].snippets).toEqual([
    "提到<em>精细</em><em>结构</em>常数变化",
    "这里的<em>结构</em>异常",
  ]);
  expect(chOut.has_more).toBe(true);
  expect(chOut.next_offset).toBe(4);

  const snOut = normalizeInBookSearch(mixed, {
    book_id: "100",
    query: "精细结构常数",
    offset: 0,
    count: 10,
    view: "snippets",
  }) as any;
  // Chapter 3's title matches exact query, so both of its snippets count as exact_match=true.
  expect(snOut.matches.map((m: any) => [m.item_id, m.exact_match])).toEqual([
    ["3", true],
    ["3", true],
    ["4", true],
    ["1", false],
    ["2", false],
  ]);

  // 2. exact=true bounded scan across multiple pages (skips fuzzy noise, stops at 5 pages, advances next_offset).
  const origFetch = globalThis.fetch;
  const seenOffsets: number[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      const off = Number(url.searchParams.get("nextOffset") ?? "0");
      seenOffsets.push(off);
      if (off === 0) {
        return Response.json(
          makePage(
            [
              {
                item_id: "10",
                title: "噪声1",
                order_id: 1,
                snippets: ["细胞壁结构"],
              },
            ],
            1,
            10,
          ),
        );
      }
      if (off === 10) {
        return Response.json(
          makePage(
            [
              {
                item_id: "11",
                title: "噪声2",
                order_id: 2,
                snippets: ["钢结构"],
              },
            ],
            1,
            20,
          ),
        );
      }
      if (off === 20) {
        return Response.json(
          makePage(
            [
              {
                item_id: "12",
                title: "精确章",
                order_id: 3,
                snippets: ["观测到精细结构常数偏移"],
              },
            ],
            1,
            30,
          ),
        );
      }
      if (off === 30) {
        return Response.json(
          makePage(
            [
              {
                item_id: "13",
                title: "噪声3",
                order_id: 4,
                snippets: ["建筑结构"],
              },
            ],
            1,
            40,
          ),
        );
      }
      if (off === 40) {
        return Response.json(
          makePage(
            [
              {
                item_id: "14",
                title: "噪声4",
                order_id: 5,
                snippets: ["语法结构"],
              },
            ],
            1,
            50,
          ),
        );
      }
      return Response.json(makePage([], 0, null));
    }),
  );

  try {
    // Hits 5-page cap with limit=2 -> stops cleanly at offset 50 with has_more=true.
    const capped = (await tool.handler(
      tool.inputSchemaObj.parse({
        book_id: "100",
        query: "精细结构常数",
        limit: 2,
        view: "chapters",
        include_exact_only: true,
      }) as any,
      {} as any,
    )) as any;
    expect(seenOffsets).toEqual([0, 10, 20, 30, 40]);
    expect(capped.returned).toBe(1);
    expect(capped.items[0]).toMatchObject({ item_id: "12", exact_match: true });
    expect(capped.has_more).toBe(true);
    expect(capped.next_offset).toBe(50);

    // Exhausted upstream terminates early with has_more=false and next_offset=null.
    seenOffsets.length = 0;
    const exhausted = (await tool.handler(
      tool.inputSchemaObj.parse({
        book_id: "100",
        query: "精细结构常数",
        offset: 50,
        limit: 2,
        view: "snippets",
        include_exact_only: true,
      }) as any,
      {} as any,
    )) as any;
    expect(seenOffsets).toEqual([50]);
    expect(exhausted.returned).toBe(0);
    expect(exhausted.has_more).toBe(false);
    expect(exhausted.next_offset).toBeNull();
  } finally {
    vi.stubGlobal("fetch", origFetch);
  }
});
