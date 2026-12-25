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
import { fixture } from "./db";
import { TOMATO_TTL } from "../../shared/tomato";
import toolsCatalog from "../../catalog/tools.json";

const ajv = new Ajv2020({ strict: false });
const te = new TextEncoder();

afterEach(() => {
  vi.unstubAllGlobals();
  vi.mocked(wasmCall).mockReset();
  clearWorkerCaches();
});

it("catalog exposes 24 tomato tools / 100 total with zero Promise<unknown> and universal freshness", () => {
  expect(toolsCatalog).toHaveLength(100);
  const tomato = toolsCatalog.filter((t) => t.service === "tomato-novel");
  expect(tomato).toHaveLength(24);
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
  expect(allSigs).toHaveLength(100);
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
      ["get_hot_search", { mode: "rank" }],
      ["list_categories", { mode: "default" }],
      ["get_book_detail", { book_id: "7143038691944959011" }],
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
  const now = Date.now();
  using clock = vi.spyOn(Date, "now").mockReturnValue(now);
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

  clock.mockReturnValue(now + 599000);
  // Second call (outline view on same book_id) hits isolate cache — wasmCall still called only once!
  const r2 = await (
    await callWorker("get_book_directory", { book_id: "999", view: "outline" })
  ).json<any>();
  expect(r2.result.structuredContent.items).toHaveLength(1);
  expect(r2.result.structuredContent.freshness).toEqual({
    ...r1.result.structuredContent.freshness,
    cached: true,
    age_sec: 599,
  });
  vi.mocked(wasmCall).mockResolvedValueOnce({
    status: 200,
    json: { data: { content_decrypted: true, content: "<p>abcdef</p>" } },
  });
  const chapter = async (offset: number) =>
    (
      await (
        await callWorker("get_chapter_content", { item_id: "123", offset })
      ).json<any>()
    ).result.structuredContent;
  const first = await chapter(0);
  clock.mockReturnValue(now + 599000 + 3599000);
  expect((await chapter(1)).freshness).toEqual({
    ...first.freshness,
    cached: true,
    age_sec: 3599,
  });
  expect(wasmCall).toHaveBeenCalledTimes(2);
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
