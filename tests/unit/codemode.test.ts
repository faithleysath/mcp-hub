import { creditDB } from "./credit-fixture";
import { Ajv } from "ajv";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { it, expect, vi, afterEach } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import gateway, { type Env } from "../../gateway/router";

import { UsageSnapshot } from "../../gateway/features/usage";
import { run as execute, search, strip } from "../../gateway/codemode";
import { scope } from "../../gateway/mcp/scope";
import { quickjs } from "../../gateway/codemode/quickjs";
import { catalog } from "../../catalog";

vi.mock("../../gateway/codemode/wasm", () => ({
  default: Reflect.construct(WebAssembly.Module, [
    readFileSync(
      "node_modules/@jitl/quickjs-wasmfile-release-sync/dist/emscripten-module.wasm",
    ),
  ]),
}));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
function storage() {
  const db = new DatabaseSync(":memory:");
  return {
    sql: {
      exec(q: string, ...a: string[]) {
        const rows = db.prepare(q).all(...a);
        return { toArray: () => rows };
      },
    },
    transactionSync: (f: () => unknown) => f(),
  } as unknown as DurableObjectStorage;
}
const waits: Promise<unknown>[] = [];
const ctx = {
  waitUntil: (p: Promise<unknown>) => waits.push(p),
} as unknown as ExecutionContext;
const run = (code: string) =>
  quickjs.run(code, async () => "{}", AbortSignal.timeout(60000), { x: ["y"] });
it("isolates code, interrupts loops, bounds fanout and output", async () => {
  await expect(run("while(true){}")).rejects.toThrow("interrupted");
  await expect(
    run(
      "return [typeof fetch,typeof setTimeout,typeof eval,typeof Function,typeof (async()=>{}).constructor]",
    ),
  ).resolves.toEqual({ value: Array(5).fill("undefined"), logs: [] });
  await expect(run("return 'x'.repeat(32746)")).resolves.toHaveProperty(
    "value.length",
    32746,
  );
  await expect(run("return 'x'.repeat(32747)")).rejects.toThrow("32 KiB");
  await expect(
    run("print('x'.repeat(17000));return 'y'.repeat(17000)"),
  ).rejects.toThrow("32 KiB");
  await expect(run("for(let i=0;i<17;i++)await hub.x.y()")).rejects.toThrow(
    "limit: 16",
  );

  await expect(
    run("globalThis.n=1;return await Promise.all([hub.x.y(),hub.x.y()])"),
  ).resolves.toEqual({ value: [{}, {}], logs: [] });
  await expect(run("return typeof n")).resolves.toEqual({
    value: "undefined",
    logs: [],
  });
});
it("queues six concurrent requests behind four host slots", async () => {
  let active = 0,
    peak = 0;
  const result = await quickjs.run(
    "return Promise.all(Array.from({length:6},(_,i)=>hub.x.y({i})))",
    async (_s, _t, { i }) => {
      peak = Math.max(peak, ++active);
      await new Promise((resolve) => setTimeout(resolve, 2));
      active--;
      return JSON.stringify(i);
    },
    AbortSignal.timeout(1000),
    { x: ["y"] },
  );
  expect(peak).toBe(4);
  expect(result.value).toEqual([0, 1, 2, 3, 4, 5]);
});
it.each([
  ["听书音色", "get_audiobook_voices"],
  ["漫剧", "get_series_detail"],
  ["书圈", "get_book_circle"],
  ["巅峰榜", "get_rank_board"],
  ["划线", "get_book_quotes"],
  ["弹幕", "get_danmaku"],
  ["番剧", "get_season"],
  ["duanping", "get_chapter_reviews"],
  ["manju", "get_series_detail"],
  ["bangumi", "get_season"],
  ["段评", "get_chapter_reviews"],
  ["motion comics", "get_series_detail"],
  ["motion comic comments", "get_series_comments"],
  ["audiobooks voices", "get_audiobook_voices"],
  ["book club", "get_book_circle"],
  ["peak rankings", "get_rank_board"],
  ["bullet comments", "get_danmaku"],
  ["anime", "get_season"],
  ["subtitles", "get_transcript"],
  ["cloudmusic playlists", "get_playlist"],
  ["wyy 热评", "get_comments"],
  ["网易云 hot comments", "get_comments"],
  ["highlights", "get_book_quotes"],
  ["番茄 目录", "get_book_directory"],
  ["番茄小说 目录", "get_book_directory"],
  ["哔哩哔哩 字幕", "get_transcript"],
  ["B站 字幕", "get_transcript"],
  ["网易云 歌词", "get_lyrics"],
  ["听书 get_book_directory", "get_book_directory"],
  ["定点截帧 resolve_link", "resolve_link"],
])("discovers %s", (query, name) => {
  expect(
    search({ query }).items.some((t) => t.signature.includes("." + name + "(")),
  ).toBe(true);
});
it("ranks exact names and titles first, paging stable ties by count and UTF-8 bytes", () => {
  expect(
    search({ query: "GET-CHAPTER-DIGEST", detail: true, limit: 1 }).items[0]
      .name,
  ).toBe("get_chapter_digest");
  const page = search({ query: "搜索", detail: true, limit: 3 });
  expect(page.items.map((t) => t.name)).toEqual([
    "search_works",
    "get_hot_search",
    "search_characters",
  ]);
  expect(
    search({ query: "搜索", detail: true, cursor: page.next_cursor }).items.map(
      (t) => t.name,
    ),
  ).toEqual([
    "search",
    "get_search_suggestions",
    "get_hot_search",
    "search",
    "get_search_discovery",
  ]);
  expect(search({ query: "bilibili" })).toEqual(
    search({ service: "bilibili" }),
  );
  const paged: ReturnType<typeof search>["items"] = [];
  let cursor: string | undefined;
  let pages = 0;
  do {
    const page = search({ limit: 50, cursor });
    expect(page.items.length).toBeGreaterThan(0);
    expect(page.items.length).toBeLessThan(50);
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(12288);
    paged.push(...page.items);
    cursor = page.next_cursor ?? undefined;
    pages++;
  } while (cursor);
  expect(pages).toBeGreaterThanOrEqual(2);
  expect(paged.map((t) => t.signature.split("(")[0])).toEqual(
    catalog.flatMap((e) =>
      e.tools.map((t) => "hub." + e.slug.replaceAll("-", "_") + "." + t.name),
    ),
  );
  for (const cursor of ["", "00", "-1", "92", " 1", "2.5", "1e3", 1])
    expect(() => search({ cursor })).toThrow(/cursor/);
  for (const limit of [0, 51, 1.1, "1"])
    expect(() => search({ limit })).toThrow(/limit/);
});
it("keeps direct matches narrow and combines recovery with access notices", () => {
  expect(search({ query: "motion comics" })).toEqual(
    search({ query: "motion comic" }),
  );
  expect(search({ query: "wyy 热评" }).total).toBe(1);
  expect(() => search({ tool: "get_book_detail", cursor: "1" })).toThrow(
    /cursor/,
  );
  const access = scope(
    {},
    { bilibili: { enabled: false, maintenanceMessage: "offline" } },
  );
  expect(search({ query: "zzzz_missing" }, access).notice).toContain(
    access.notice + " No matches",
  );
  expect(search({ tool: "get_category_results" }).items[0].signature).toContain(
    "filters?:Record<string, string>",
  );
  expect(search({ tool: "call_read_api" }).items[0].signature).toContain(
    "api_id:",
  );
});
it("renders nullable JSON Schema type arrays as unions", () => {
  const rank = search({ tool: "get_rank_board" }).items[0].signature;
  expect(rank).toContain("rank_name:string|null");
  expect(rank).toContain("next_offset?:number|null");
  expect(search({ tool: "get_category_results" }).items[0].signature).toContain(
    "next_cursor:string|null",
  );
});
it("discovers compact definitions and limits attachments", () => {
  const found = [];
  let cursor: string | undefined;
  do {
    const page = search({ detail: true, limit: 50, cursor });
    expect(page.total).toBe(91);
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(24576);
    expect(page.items.length).toBeGreaterThan(0);
    found.push(...page.items);
    cursor = page.next_cursor ?? undefined;
    if (cursor) expect(cursor).toBe(String(found.length));
  } while (cursor);
  expect(found).toHaveLength(91);
  expect(new Set(found.map((t) => t.id)).size).toBe(91);
  expect(search({ tool: "bilibili.search" }).items.map((t) => t.id)).toEqual([
    "bilibili.search",
  ]);
  for (const t of found) {
    expect(t.description?.trim()).toBeTruthy();
    expect(t.outputSchema?.type).toBe("object");
    expect(t.signature).not.toContain("Promise<unknown>");
  }
  expect(JSON.stringify(found)).not.toMatch(
    /\$schema|9007199254740991|string\|string/,
  );
  expect(
    search({ tool: "bilibili.resolve_link" }).items[0].signature,
  ).toContain("input:string");
  expect(search({ query: "zzzz_missing" }).notice).toContain("service enum");
  expect(
    search({ query: "get_chapter_digests", detail: true }).items,
  ).toContainEqual(expect.objectContaining({ name: "get_chapter_digests" }));
  expect(found.map((t: any) => t.name).sort()).toEqual(
    catalog.flatMap((e) => e.tools.map((t) => t.name)).sort(),
  );
  const images: any[] = [];
  const json = strip(
    {
      content: [
        ...Array(9).fill({
          type: "image",
          mimeType: "image/jpeg",
          data: "SECRET",
        }),
        { type: "text", text: "text" },
      ],
    },
    images,
  );
  expect(images).toHaveLength(8);
  expect(json).toContain("images");
  expect(json).not.toContain("SECRET");
  const payload = (n: number) =>
    strip({ content: [], structuredContent: "x".repeat(n) }, []);
  expect(payload(131070)).toHaveLength(131072);
  expect(() => payload(131071)).toThrow(/RESULT_TOO_LARGE.*128 KiB/);
});
it("SDK handshake, shared IP pipeline, images, notification and feedback isolation", async () => {
  const limit = vi.fn(async () => ({ success: true })),
    writeDataPoint = vi.fn();
  const ledger = vi.fn();
  const env = {
    IP_SALT: "local",
    EDGE_IP_GUARD: { limit },
    DB: creditDB(),
    EVENTS: { writeDataPoint },
    LEDGER: { get: () => ({ fetch: ledger }), idFromName: vi.fn() },
    BILIBILI_ORIGIN_KEY: "test",
    TOMATO_NOVEL: {
      fetch: vi.fn(async () =>
        Response.json({ result: { content: [{ type: "text", text: "ok" }] } }),
      ),
    },
  } as unknown as Env;
  const overview = {
    video: "av123",
    part: 1,
    duration: 30,
    source: "videoshot",

    coverage: { start: 0, end: 30, complete: true },
    sampling: { sampled_frames: 1, method: "index" },
    segments: [{ start: 0, end: 30, layout: "A" }],
    peaks: [],
    frames: [{ time: 0, edge_density: 0 }],
  };
  const origin = vi.fn(async () =>
    Response.json({
      structuredContent: overview,
      cached: false,
      fetched_at: new Date().toISOString(),
      content: [{ type: "image", mimeType: "image/jpeg", data: "PIXELS" }],
    }),
  );
  vi.stubGlobal("fetch", origin);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("https://mcp.isok.dev/mcp"), {
      fetch: async (input, init) => {
        const r = new Request(input as string, init as RequestInit);
        r.headers.set("CF-Connecting-IP", "192.0.2.8");
        return gateway.fetch(r, env, ctx);
      },
    }),
  );
  const listed = (await client.listTools()).tools;
  expect(JSON.stringify(listed)).not.toMatch(/\p{Script=Han}/u);
  for (const t of listed) {
    for (const param of Object.values(t.inputSchema.properties ?? {}))
      expect(param).toHaveProperty("description", expect.any(String));
    expect(t.title).toBeTruthy();
    expect(t.inputSchema.additionalProperties).toBe(false);
    expect(t.outputSchema?.type).toBe("object");
    expect(t.annotations).toEqual({
      readOnlyHint: t.name !== "submit_feedback",
      destructiveHint: false,
      idempotentHint: t.name === "search_tools",
      openWorldHint: t.name !== "search_tools",
    });
    const bad = await client.callTool({
      name: t.name,
      arguments: { extra: true },
    });
    expect(bad.isError).toBe(true);
    expect(bad).not.toHaveProperty("structuredContent");
  }
  const validate = new Ajv().compile(listed[0].outputSchema!);
  for (const detail of [false, true]) {
    const result = search({ detail });
    expect(result.total).toBe(91);
    expect(result.next_cursor).toBe(String(result.items.length));
    expect(validate({ ...result, total: undefined })).toBe(false);
    expect(validate(result), JSON.stringify(validate.errors)).toBe(true);
    expect(validate({ ...result, limits: {} })).toBe(false);
  }
  const found = await client.callTool({
    name: "search_tools",
    arguments: {
      service: "tomato_novel",
      query: "TOMATO_novel  GET-CHAPTER-DIGESTS",
      detail: true,
    },
  });
  expect(found.structuredContent).toMatchObject({
    items: [
      {
        signature: expect.stringMatching(/Promise<.*pending_item_ids/),
        outputSchema: { type: "object" },
      },
    ],
  });
  expect(search({ query: "tomato-novel get_video" }).items).toEqual([]);
  expect(listed.map((t) => t.name)).toEqual([
    "search_tools",
    "run_code",
    "submit_feedback",
  ]);
  expect(listed[1].description).toContain("catch ToolError with try/catch");
  const invoke = (code: string) =>
    client.callTool({ name: "run_code", arguments: { code } });
  for (const [code, reason] of [
    ["你".repeat(10923), "Code exceeds 32 KiB"],
    ["return )", "SyntaxError"],
    ["return null.x", "TypeError"],
    ["return absent", "ReferenceError"],
    ["return new Array(-1)", "RangeError"],
    ["throw Error('/Users/private\\nsecret')", "Script threw"],
  ]) {
    const bad = await invoke(code);
    expect(bad.isError).toBe(true);
    expect(bad).not.toHaveProperty("structuredContent");
    expect(JSON.stringify(bad.content)).toContain(reason);
    expect(JSON.stringify(bad.content)).not.toMatch(
      /secret|Users|stack|node_modules/,
    );
  }
  limit.mockClear();
  const result = await invoke(
    "await hub.tomato_novel.get_hot_search();return await hub.call('bilibili','get_overview',{video:'av123'})",
  );
  expect(result.content).toEqual([
    {
      type: "text",
      text: JSON.stringify({
        value: {
          freshness: JSON.parse((result.content as any)[0].text).value
            .freshness,
          ...overview,
          images: [{ kind: "image", mimeType: "image/jpeg", index: 0 }],
        },
        logs: [],
      }),
    },
    { type: "image", mimeType: "image/jpeg", data: "PIXELS" },
  ]);
  expect(limit).toHaveBeenCalledTimes(1);
  expect(limit).toHaveBeenCalledWith({ key: "192.0.2.8" });
  expect(ledger).not.toHaveBeenCalled();
  await Promise.all(waits);
  expect(writeDataPoint.mock.calls.map(([p]) => p.blobs[0])).toEqual(
    expect.arrayContaining(["hub", "tomato-novel", "bilibili"]),
  );
  expect(
    (await invoke("return hub.bilibili.submit_feedback({})")).isError,
  ).toBe(true);

  expect(
    writeDataPoint.mock.calls.some(
      ([p]) =>
        p.blobs[1] === "notifications/initialized" &&
        p.blobs[3] === "notification",
    ),
  ).toBe(true);
  await client.close();
});
const sandboxEnv = {
  LEDGER: {
    idFromName: () => 1,
    get: () => ({ fetch: async () => Response.json(true) }),
  },
} as unknown as Env;
it("returns a resumable page for oversized service discovery without stopping the script", async () => {
  const invoke = vi.fn();
  const result = await execute(
    sandboxEnv,
    "ip",
    'const page=hub.api("tomato-novel");return [page,hub.api({service:"tomato-novel", cursor:page.next_cursor}).items[0]]',
    invoke,
  );
  const page = search({ service: "tomato-novel", limit: 50 });
  expect(page.next_cursor).toBeTruthy();
  expect(result.structuredContent.value).toEqual([
    page,
    search({ service: "tomato-novel", cursor: page.next_cursor }).items[0],
  ]);
  expect(invoke).not.toHaveBeenCalled();
});
it.each([
  ["too_large", "REQUEST_FAILED"],
  [JSON.stringify({ code: -404, error: "busy" }), "NOT_FOUND"],
  [
    JSON.stringify({
      code: -101,
      error: "Login required; choose a public resource",
    }),
    "REQUEST_FAILED",
  ],
  [JSON.stringify({ code: 429, error: "invalid" }), "RATE_LIMITED"],
  [
    JSON.stringify({
      code: "upstream_error",
      retryable: true,
      message: "invalid",
    }),
    "REQUEST_FAILED",
  ],
  [
    JSON.stringify({
      code: "invalid_arguments",
      message: "Missing book_id",
      next_action: "check item_id",
    }),
    "INVALID_ARGUMENTS: check required fields",
  ],
  ...[
    "NetEase response exceeds 4 MiB",
    "Transcription busy",
    "AI quota exhausted",
    "Media service under maintenance",
    "Speech not found",
    "Invalid arguments",
    "Chapter read rate limited",
    "网易云响应超过 4 MiB",
    "COOLDOWN",
    "missing book_id",
  ].map((message) => [message, "REQUEST_FAILED"]),
])(
  "categorizes %s without guessing an ambiguous field",
  async (message, expected) => {
    await expect(
      execute(
        sandboxEnv,
        "ip",
        "await hub.tomato_novel.get_chapter_comments({})",
        async () =>
          Response.json({
            result: {
              isError: true,
              content: [{ type: "text", text: message }],
            },
          }),
      ),
    ).rejects.toThrow(expected);
  },
);
it.each([
  [
    "INVALID_ARGUMENT",
    "missing id",
    "INVALID_ARGUMENTS: check required fields",
  ],
  ["invalid_link", "busy", "INVALID_ARGUMENTS"],
  ["book_unavailable", "invalid", "NOT_FOUND"],
  ["too_large", "quota", "LIMIT_EXCEEDED"],
  ["rate_limited", "busy", "RATE_LIMITED"],
  ["BUDGET_EXHAUSTED", "invalid", "BUDGET_EXHAUSTED"],
  ["COOLDOWN", "quota", "BUSY"],
  ["MAINTENANCE", "invalid", "MAINTENANCE"],
  ["TIMEOUT", "工具调用超过 10 秒", "TIMEOUT"],
  ["invalid_response", "章节正文响应格式异常", "INVALID_RESPONSE"],
  ["INVALID_RESPONSE", "网易云响应格式无效", "INVALID_RESPONSE"],
])(
  "classifies %s without treating MCP wrapper keys as arguments",
  async (code, message, expected) => {
    const invoke = async () =>
      Response.json({
        result: {
          isError: true,
          structuredContent: { code },
          content: [{ type: "text", text: message }],
        },
      });
    await expect(
      execute(
        sandboxEnv,
        "ip",
        'await hub.netease_music.get_covers({type:"song"})',
        invoke,
      ),
    ).rejects.toThrow(expected);
  },
);
it("discovers only scoped tools synchronously without spending business calls", async () => {
  const access = scope(
    { services: ["bilibili"], tools: ["tomato-novel.get_hot_search"] },
    { bilibili: { enabled: false, maintenanceMessage: "offline" } },
  );
  const invoke = vi.fn(async () => Response.json({ result: { content: [] } }));
  const script = (code: string) =>
    execute(sandboxEnv, "ip", code, invoke, access);
  const result = await script(
    `return [hub.api(),hub.api("tomato_novel"),await hub.api("tomato-novel.get-hot-search"),hub.api({limit:1}),hub.api("bilibili"),hub.api("tomato_novel.get_book_detail"),hub.api("netease-music")]`,
  );
  expect(result.structuredContent.value).toEqual([
    [{ service: "tomato-novel", name: expect.any(String), count: 1 }],
    search({ service: "tomato_novel", limit: 50 }, access),
    search({ detail: true }, access).items[0],
    search({ limit: 1 }, access),
    search({ service: "bilibili", limit: 50 }, access),
    null,
    search({ service: "netease-music", limit: 50 }, access),
  ]);
  expect(invoke).not.toHaveBeenCalled();
  await script(
    "for(let i=0;i<20;i++)hub.api();for(let i=0;i<16;i++)await hub.tomato_novel.get_hot_search()",
  );
  expect(invoke).toHaveBeenCalledTimes(16);
  await expect(
    script("try{for(let i=0;i<21;i++)hub.api()}catch{}"),
  ).rejects.toThrow(/20 queries/);
  await expect(script("hub.api({unknown:1})")).rejects.toThrow(
    /Invalid search/,
  );
});
it("preserves structured errors across QuickJS without trusting guest messages", async () => {
  const script = (code: string) =>
    execute(
      sandboxEnv,
      "ip",
      code,
      async () =>
        Response.json({
          result: {
            isError: true,
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  code: "INVALID_ARGUMENTS",
                  retryable: false,
                }),
              },
            ],
          },
        }),
      scope({ tools: ["bilibili.search"] }),
    );
  await expect(script("await hub.bilibili.search({})")).rejects.toMatchObject({
    code: "INVALID_ARGUMENTS",
  });
  await expect(
    script("try{await hub.call('netease-music','search',{})}catch{}"),
  ).rejects.toMatchObject({ code: "TOOL_NOT_ALLOWED" });
  await expect(
    script("try{await hub.bilibili.search({})}catch(e){return e.code}"),
  ).resolves.toMatchObject({
    structuredContent: { value: "INVALID_ARGUMENTS" },
  });
  await expect(
    script(
      "try{await hub.bilibili.search({})}catch(e){throw {name:e.name,message:e.message,code:e.code}}",
    ),
  ).rejects.toThrow("Script threw");
});
it("keeps chosen image indices in guest order and rejects bad selections", async () => {
  const content = Array.from({ length: 9 }, (_, i) => ({
    type: "image",
    mimeType: "image/png",
    data: String(i),
  }));
  const script = (code: string) =>
    execute(
      sandboxEnv,
      "ip",
      "await hub.tomato_novel.get_hot_search();" + code,
      async () => Response.json({ result: { content } }),
    );
  expect((await script("")).content.slice(1)).toEqual(content.slice(0, 8));
  expect(
    (await script("hub.images.keep([7,6,5,4,3,2,1,0])")).content.slice(1),
  ).toEqual(content.slice(0, 8).reverse());
  const kept = await script(
    "hub.images.keep([2,0,2]);return Object.isFrozen(hub.images)",
  );
  expect(kept.structuredContent.value).toBe(true);
  expect(kept.content.slice(1)).toEqual([content[2], content[0]]);
  expect((await script("hub.images.keep([])")).content).toHaveLength(1);
  for (const bad of [
    "",
    "0",
    "null",
    "{}",
    "[-1]",
    "[1.5]",
    "[8]",
    "['1']",
    "[null]",
  ])
    await expect(script("hub.images.keep(" + bad + ")")).rejects.toThrow(
      /non-negative integer indices/,
    );
});
it.each(["try{await f()}catch{}", "await Promise.allSettled([f()])"])(
  "reports sanitized policy failures despite %s",
  async (end) => {
    const invoke = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ result: { content: [] } }))
      .mockResolvedValueOnce(
        new Response("https://internal/SECRET", {
          status: 429,
          headers: { "Retry-After": "17" },
        }),
      );
    const tool = "tomato-novel.get_hot_search";
    const result = execute(
      sandboxEnv,
      "ip",
      "const f=()=>hub.tomato_novel.get_hot_search({private:'SECRET'});await f();" +
        end,
      invoke,
    );
    await expect(result).rejects.toMatchObject({
      receipt: {
        started: 2,
        succeeded: 1,
        failed: 1,
        unconfirmed: 0,
        calls: [
          { tool, status: "succeeded" },
          {
            tool,
            status: "failed",
            code: "RATE_LIMITED",
            retry_after_seconds: 17,
          },
        ],
      },
    });
    await result.catch((e) =>
      expect(JSON.stringify(e.receipt)).not.toMatch(/SECRET|internal|private/),
    );
  },
);
it.each([false, true])(
  "drops queued calls on uncaught script errors (await first: %s)",
  async (awaitFirst) => {
    const invoke = vi.fn().mockImplementation(() => new Promise(() => {}));
    if (awaitFirst)
      invoke.mockResolvedValueOnce(Response.json({ result: { content: [] } }));
    await expect(
      execute(
        sandboxEnv,
        "ip",
        `const f=hub.tomato_novel.get_hot_search;
         const first=f(); f(); f(); f(); f(); f();
         ${awaitFirst ? "await first;" : ""}
         throw new Error("stop")`,
        invoke,
      ),
    ).rejects.toMatchObject({
      message: expect.stringContaining("Script threw"),
      receipt: {
        started: 4,
        succeeded: awaitFirst ? 1 : 0,
        failed: 0,
        unconfirmed: awaitFirst ? 3 : 4,
        calls: [
          awaitFirst
            ? { status: "succeeded" }
            : { status: "unconfirmed", code: "INTERRUPTED" },
          ...Array(3).fill({ status: "unconfirmed", code: "INTERRUPTED" }),
        ],
      },
    });
    expect(invoke).toHaveBeenCalledTimes(4);
    for (const call of invoke.mock.calls) expect(call[3].aborted).toBe(true);
  },
);
it("excludes queued calls and marks only in-flight calls unconfirmed on hard stop", async () => {
  const invoke = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockImplementation(() => new Promise(() => {}));
  await expect(
    execute(
      sandboxEnv,
      "ip",
      "const f=hub.tomato_novel.get_hot_search;await Promise.allSettled([f(),f(),f(),f(),f()])",
      invoke,
    ),
  ).rejects.toMatchObject({
    receipt: {
      started: 4,
      succeeded: 0,
      failed: 1,
      unconfirmed: 3,
      calls: [
        { status: "failed", code: "MAINTENANCE" },
        ...Array(3).fill({ status: "unconfirmed", code: "INTERRUPTED" }),
      ],
    },
  });
  expect(invoke).toHaveBeenCalledTimes(4);
});
it("unwraps structured, text and image results, preserves raw and rejects only business failures", async () => {
  const invoke = vi.fn(async (_e: unknown, _name: string, args: any) => {
    const text = (text: string) => ({ type: "text", text });
    const result = args.fail
      ? {
          isError: true,
          content: [text(JSON.stringify({ code: "NOT_FOUND" }))],
        }
      : args.plain
        ? { content: [text("plain")] }
        : {
            structuredContent: { id: 7 },
            content: [
              text('{"id":3}'),
              { type: "image", mimeType: "image/png", data: "pixels" },
            ],
          };
    return Response.json({ result });
  });
  const r = await execute(
    sandboxEnv,
    "ip",
    `
    const f=hub.tomato_novel.get_hot_search;
    try{await f({fail:true})}catch(e){console.warn(e.message)}
    const pair=await Promise.allSettled([f(null),f({plain:true})]);
    console.info("one");console.error("two");print("three");
    const data=await f();
    const raw=await hub.raw.tomato_novel.get_hot_search();
    return [pair[0].status,pair[1].value,data,raw.content[0].text,raw.content[1].index]
  `,
    invoke,
  );
  expect(r.structuredContent).toEqual({
    value: [
      "rejected",
      "plain",
      { id: 7, images: [{ kind: "image", index: 0, mimeType: "image/png" }] },
      '{"id":3}',
      1,
    ],
    logs: [
      "tomato-novel.get_hot_search: NOT_FOUND: item not found; check the identifier.",
      "one",
      "two",
      "three",
    ],
  });
  expect(r.content).toHaveLength(3);
  expect(JSON.stringify(r.structuredContent)).not.toContain("pixels");
});
it("only forwards host-approved diagnostics for uncaught tool errors", async () => {
  const invoke = async () =>
    Response.json({
      error: {
        code: -32602,
        message: "Invalid arguments\nhttps://internal/private SECRET",
      },
    });
  const call = "await hub.tomato_novel.get_hot_search()";
  await expect(execute(sandboxEnv, "ip", call, invoke)).rejects.toThrow(
    /^tomato-novel.get_hot_search: INVALID_ARGUMENTS: [^\n]{1,140}$/,
  );
  const caught = await execute(
    sandboxEnv,
    "ip",
    "try{" + call + "}catch(e){return e.message}",
    invoke,
  );
  expect(caught.structuredContent.value).not.toMatch(/internal|SECRET/);
  await expect(
    run("throw {name:'ToolError',message:'SECRET'}"),
  ).rejects.toThrow("Script threw");
});
it("hard-stops on a busy transcription slot even when the guest catches errors", async () => {
  const reply = Response.json({
    result: {
      isError: true,
      content: [{ type: "text", text: JSON.stringify({ code: "BUSY" }) }],
    },
  });
  await expect(
    execute(
      sandboxEnv,
      "ip",
      "try{await hub.bilibili.get_transcript({})}catch{}return 1",
      async () => reply,
    ),
  ).rejects.toThrow("BUSY");
});
it("never lets guest catches swallow policy failures, interrupts or cancellation", async () => {
  const code = "try{await hub.tomato_novel.get_hot_search()}catch{}return 1";
  for (const [expected, reply] of [
    ["RATE_LIMITED", new Response(null, { status: 429 })],
    [
      "BUDGET_EXHAUSTED",
      Response.json({
        result: {
          isError: true,
          content: [
            {
              type: "text",
              text: JSON.stringify({ code: "BUDGET_EXHAUSTED" }),
            },
          ],
        },
      }),
    ],
    [
      "MAINTENANCE",
      Response.json({ error: { code: 503, message: "maintenance" } }),
    ],
  ] as const) {
    await expect(
      execute(sandboxEnv, "ip", code, async () => reply),
    ).rejects.toThrow(expected);
  }
  await expect(
    quickjs.run(
      "try{await hub.x.y()}catch{}return 1",
      () => new Promise(() => {}),
      AbortSignal.timeout(20),
      { x: ["y"] },
    ),
  ).rejects.toThrow("Timeout");
  const abort = new AbortController();
  await expect(
    execute(
      sandboxEnv,
      "ip",
      code,
      async () => {
        abort.abort();
        return new Promise<Response>(() => {});
      },
      undefined,
      abort.signal,
    ),
  ).rejects.toMatchObject({
    message: "Timeout",
    receipt: {
      started: 1,
      unconfirmed: 1,
      calls: [{ status: "unconfirmed", code: "TIMEOUT" }],
    },
  });
  for (const js of [
    "while(true){}",
    "for(let i=0;i<17;i++)await hub.x.y()",
    "await Promise.allSettled(Array.from({length:17},()=>hub.x.y()))",
  ]) {
    await expect(run("try{" + js + "}catch{}return 1")).rejects.toThrow(
      /limit|interrupted/,
    );
  }
});
it("dispatches every registered business tool through the same callback", async () => {
  const env = {
    LEDGER: {
      get: () => ({ fetch: () => Response.json(true) }),
      idFromName: vi.fn(),
    },
  } as unknown as Env;
  for (const e of catalog)
    for (const tool of e.tools) {
      const invoke = vi.fn(async () =>
        Response.json({ result: { content: [] } }),
      );
      await execute(
        env,
        "ip",
        "return hub." + e.slug.replaceAll("-", "_") + "." + tool.name + "({})",
        invoke,
      );
      expect(invoke).toHaveBeenCalledWith(
        e,
        tool.name,
        {},
        expect.any(AbortSignal),
      );
    }
});

it("redacts usage, coalesces refresh, serves stale, rejects query before cache", async () => {
  vi.useFakeTimers();
  const row = {
    slug: "bilibili",
    tool: "get_video",
    calls: "5",
    region: "private",
  };
  const query = vi
    .fn()
    .mockResolvedValueOnce({
      data: [
        row,
        { ...row, tool: "submit_feedback" },
        { ...row, tool: "old" },
        { ...row, tool: "search", calls: 4 },
      ],
    })
    .mockRejectedValue(Error());
  const snap = new UsageSnapshot(storage().sql);
  const match = vi.fn(),
    put = vi.fn(async () => {});
  vi.stubGlobal("caches", { default: { match, put } });
  const get = (suffix: string) =>
    gateway.fetch(
      new Request("https://mcp.isok.dev/api/usage" + suffix),
      {
        SQL: { query },
        LEDGER: {
          get: () => ({
            fetch: async (_: string, init?: RequestInit) =>
              Response.json(
                snap.get(init ? JSON.parse(String(init.body)) : undefined),
              ),
          }),
          idFromName: vi.fn(),
        },
      } as unknown as Env,
      ctx,
    );
  expect((await get("?a=1")).status).toBe(400);
  expect(match).not.toHaveBeenCalled();
  expect((await get("")).headers.get("Cache-Control")).toContain(
    "s-maxage=600",
  );
  expect(put).toHaveBeenCalledTimes(1);
  expect(await (await get("")).json()).toEqual({ bilibili: { get_video: 5 } });
  expect(query).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(900001);
  expect(await (await get("")).json()).toEqual({ bilibili: { get_video: 5 } });
  expect(query).toHaveBeenCalledTimes(2);
  match.mockResolvedValueOnce(
    Response.json(
      {},
      { headers: { "Cache-Control": "public, max-age=14400, s-maxage=600" } },
    ),
  );
  expect((await get("")).headers.get("Cache-Control")).toBe(
    "public, max-age=300, s-maxage=600",
  );
  expect(put).toHaveBeenCalledTimes(3);
});
