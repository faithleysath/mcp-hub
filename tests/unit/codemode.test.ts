import { adapters } from "../../gateway/adapters";
import { fixture, auth } from "./db";
import { Ajv } from "ajv";
import { readFileSync } from "node:fs";
import { it, expect, vi, afterEach } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import gateway, { type Env } from "../../gateway/router";

import {
  hubTools,
  run as execute,
  search,
  strip,
} from "../../gateway/codemode";
import { scope } from "../../gateway/mcp/scope";
import { quickjs } from "../../gateway/codemode/quickjs";
import { catalog, meta, toolCount } from "../../catalog";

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
  ["书圈", "list_community"],
  ["巅峰榜", "discover_catalog"],
  ["划线", "list_community"],
  ["弹幕", "get_danmaku"],
  ["番剧", "get_season"],
  ["duanping", "list_community"],
  ["bangumi", "get_season"],
  ["段评", "list_community"],
  ["book club", "list_community"],
  ["peak rankings", "discover_catalog"],
  ["bullet comments", "get_danmaku"],
  ["anime", "get_season"],
  ["subtitles", "get_subtitles"],
  ["cloudmusic playlists", "get_playlist"],
  ["wyy 热评", "get_comments"],
  ["网易云 hot comments", "get_comments"],
  ["highlights", "list_community"],
  ["番茄 目录", "get_directory"],
  ["番茄小说 目录", "get_directory"],
  ["哔哩哔哩 字幕", "get_subtitles"],
  ["B站 字幕", "get_subtitles"],
  ["网易云 歌词", "get_lyrics"],
  ["目录 get_directory", "get_directory"],
  ["定点截帧 resolve_link", "resolve_link"],
])("discovers %s", (query, name) => {
  expect(
    search({ query }).items.some((t) => t.signature.includes("." + name + "(")),
  ).toBe(true);
});
it("ranks exact names and titles first, paging stable ties by count and UTF-8 bytes", () => {
  expect(
    search({ query: "SUMMARIZE-TEXT", detail: true, limit: 1 }).items[0].name,
  ).toBe("summarize_text");
  const page = search({ query: "搜索", detail: true, limit: 3 });
  expect(page.items.map((t) => t.name)).toEqual([
    "search_books",
    "search_book_text",
    "search_library",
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
  for (const cursor of ["", "00", "-1", "101", " 1", "2.5", "1e3", 1])
    expect(() => search({ cursor })).toThrow(/cursor/);
  for (const limit of [0, 51, 1.1, "1"])
    expect(() => search({ limit })).toThrow(/limit/);
});
it("describes every enabled service and keeps scoped searches tool-specific", () => {
  for (const slug of [undefined, ...catalog.map((e) => e.slug)]) {
    const access = scope(
      Object.fromEntries(
        catalog.map((e) => [e.slug, { enabled: !slug || e.slug === slug }]),
      ),
    );
    const description = hubTools(access).tools[0].description;
    expect([...description].length).toBeLessThanOrEqual(240);
    const missing = search({ query: "zzzz_missing" }, access);
    expect(missing.service_instructions).toEqual({});
    for (const e of catalog) {
      const label = e.slug + "(" + e.tools.length + ") ";
      const enabled = !slug || e.slug === slug;
      expect(description.includes(label)).toBe(enabled);
      expect(missing.notice?.includes(label)).toBe(enabled);
      if (enabled)
        expect(description.split(label)[1]).toMatch(/^\p{Script=Han}/u);
    }
  }
  for (const query of ["临时储物柜", "按需"])
    expect(search({ service: "files", query }).total).toBe(0);
  expect(
    search({ service: "files", query: "file storage" }).items.map((t) => t.id),
  ).toEqual(["files.list_files"]);
  expect(search({ service: "files", query: "撤销短链" }).items[0].id).toBe(
    "files.revoke_link",
  );
});

it("attaches guides only for services on the returned page and bounds long guides", () => {
  for (const detail of [false, true]) {
    const page = search({ cursor: "16", limit: 2, detail });
    expect(page.items.map((t) => t.id.split(".")[0])).toEqual([
      "tomato-novel",
      "bilibili",
    ]);
    expect(page.service_instructions["tomato-novel"]).toBe(
      meta["tomato-novel"].instructions,
    );
    expect([...page.service_instructions.bilibili]).toHaveLength(500);
    expect(page.service_instructions.bilibili).toMatch(/已截断/);
    const files = search({ service: "files", limit: 2, detail });
    expect(files.service_instructions).toEqual({
      files: meta.files.instructions,
    });
    expect("annotations" in files.items[0]).toBe(detail);
  }
  expect(
    search({ service: "netease-music" }).service_instructions["netease-music"],
  ).toBe(meta["netease-music"].instructions);
});

it("suggests a scoped tool for misspellings without executing it or echoing guest data", async () => {
  const invoke = vi.fn(async () => Response.json({}));
  for (const code of [
    "await hub.files.creat_link({})",
    'await hub.call("files","creat_link",{})',
    "await hub.tomato_novel.get_chpter({})",
  ]) {
    await expect(execute(code, invoke)).rejects.toThrow(
      code.includes("files")
        ? /UNKNOWN_TOOL.*create_link/
        : /UNKNOWN_TOOL.*get_chapter/,
    );
  }
  await expect(
    execute(
      'await hub.call("files","creat_link",{})',
      invoke,
      scope({ files: { enabled: false } }),
    ),
  ).rejects.toThrow(/UNKNOWN_TOOL.*search_tools$/);
  expect(invoke).not.toHaveBeenCalled();
});

it("keeps direct matches narrow and combines recovery with access notices", () => {
  expect(search({ query: "motion comics" })).toEqual(
    search({ query: "motion comic" }),
  );
  expect(search({ query: "wyy 热评" }).total).toBe(1);
  expect(() => search({ tool: "get_book_detail", cursor: "1" })).toThrow(
    /cursor/,
  );
  const access = scope({
    bilibili: { enabled: false },
  });
  expect(search({ query: "zzzz_missing" }, access).notice).toContain(
    access.notice + " No matches",
  );
  expect(search({ tool: "get_book" }).items[0].signature).toContain(
    "book_id?:string",
  );
  expect(search({ tool: "call_read_api" }).items[0].signature).toContain(
    "api_id:",
  );
});
it("renders nullable JSON Schema type arrays as unions", () => {
  const rank = search({ tool: "get_directory" }).items[0].signature;
  expect(rank).toContain("next_offset:number|null");
  expect(search({ tool: "list_community" }).items[0].signature).toContain(
    "next_cursor:string|null",
  );
});
import { MediaVault } from "../../gateway/codemode/vault";
it("discovers compact definitions and limits attachments", () => {
  const found = [];
  let cursor: string | undefined;
  do {
    const page = search({ detail: true, limit: 50, cursor });
    expect(page.total).toBe(toolCount);
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(24576);
    expect(page.items.length).toBeGreaterThan(0);
    found.push(...page.items);
    cursor = page.next_cursor ?? undefined;
    if (cursor) expect(cursor).toBe(String(found.length));
  } while (cursor);
  expect(found).toHaveLength(toolCount);
  expect(new Set(found.map((t) => t.id)).size).toBe(toolCount);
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
    search({ query: "summarize_text", detail: true }).items,
  ).toContainEqual(expect.objectContaining({ name: "summarize_text" }));
  expect(found.map((t: any) => t.name).sort()).toEqual(
    catalog.flatMap((e) => e.tools.map((t) => t.name)).sort(),
  );
  const images = new MediaVault();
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
  expect(() => images.export(JSON.parse(json))).toThrow();
  expect(json).toContain("images");
  expect(json).not.toContain("SECRET");
  const payload = (n: number) =>
    strip({ content: [], structuredContent: "x".repeat(n) }, images);
  expect(payload(131070)).toHaveLength(131072);
  expect(() => payload(131071)).toThrow(/RESULT_TOO_LARGE.*128 KiB/);
});
it("SDK handshake, images and notification", async () => {
  const env = {
    DB: fixture().DB,
    BILIBILI_ORIGIN_KEY: "test",
    TOMATO_RUNTIME: {},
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
      content: [{ type: "image", mimeType: "image/jpeg", data: "/9j/" }],
    }),
  );
  vi.stubGlobal("fetch", origin);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("https://mcp.isok.dev/mcp"), {
      fetch: async (input, init) => {
        const r = new Request(input as string, init as RequestInit);
        r.headers.set("Authorization", auth.Authorization);
        return gateway.fetch(r, env, ctx);
      },
    }),
  );
  const listed = (await client.listTools()).tools;
  for (const t of listed) {
    expect(t.title).toMatch(/\p{Script=Han}/u);
    expect(t.description).toMatch(/\p{Script=Han}/u);
  }
  for (const t of listed) {
    for (const param of Object.values(t.inputSchema.properties ?? {}))
      expect(param).toHaveProperty("description", expect.any(String));
    expect(t.title).toBeTruthy();
    expect(t.inputSchema.additionalProperties).toBe(false);
    expect(t.outputSchema?.type).toBe("object");
    expect(t.annotations).toEqual({
      readOnlyHint: t.name === "search_tools",
      destructiveHint: t.name === "run_code",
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
    expect(result.total).toBe(toolCount);
    expect(result.next_cursor).toBe(String(result.items.length));
    expect(validate({ ...result, total: undefined })).toBe(false);
    expect(validate(result), JSON.stringify(validate.errors)).toBe(true);
    expect(validate({ ...result, limits: {} })).toBe(false);
    expect(validate({ ...result, service_instructions: { files: 123 } })).toBe(
      false,
    );
    expect(
      validate({
        ...result,
        items: [{ ...result.items[0], annotations: { readOnlyHint: "yes" } }],
      }),
    ).toBe(false);
  }
  const found = await client.callTool({
    name: "search_tools",
    arguments: {
      service: "ai",
      query: "AI SUMMARIZE-TEXT",
      detail: true,
    },
  });
  expect(found.structuredContent).toMatchObject({
    service_instructions: { ai: meta.ai.instructions },
    items: [
      {
        annotations: { readOnlyHint: true },
        signature: expect.stringMatching(/Promise<.*summary/),
        outputSchema: { type: "object" },
      },
    ],
  });
  expect(search({ query: "tomato-novel get_video" }).items).toEqual([]);
  expect(listed.map((t) => t.name)).toEqual(["search_tools", "run_code"]);
  expect(listed[1].description).toContain("ToolError");
  expect(listed[1].description).toContain("err.code");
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
  const result = await invoke(
    "await hub.bilibili.get_overview({video:'av123'});return await hub.call('bilibili','get_overview',{video:'av123'})",
  );
  expect(JSON.parse((result.content as any)[0].text).value).toMatchObject({
    ...overview,
    images: [{ kind: "image", mime_type: "image/jpeg", content_index: 1 }],
  });
  expect((result.content as any)[1]).toMatchObject({
    type: "image",
    data: "/9j/",
  });
  await Promise.all(waits);
  await client.close();
});
it("returns a resumable page for oversized service discovery without stopping the script", async () => {
  const invoke = vi.fn();
  const result = await execute(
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
      execute("await hub.tomato_novel.list_community({})", async () =>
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
      execute('await hub.netease_music.get_covers({type:"song"})', invoke),
    ).rejects.toThrow(expected);
  },
);
it("discovers only scoped tools synchronously without spending business calls", async () => {
  const access = scope({
    files: { enabled: false },
    ai: { enabled: false },
    bilibili: { enabled: false },
    "netease-music": { enabled: false },
  });
  const invoke = vi.fn(async () => Response.json({ result: { content: [] } }));
  const script = (code: string) => execute(code, invoke, access);
  const result = await script(
    `return [hub.api(),hub.api("tomato_novel"),await hub.api("tomato-novel.search-books"),hub.api({limit:1}),hub.api("bilibili"),hub.api("tomato_novel.get_book"),hub.api("netease-music")]`,
  );
  expect(result.structuredContent.value).toEqual([
    [
      {
        service: "tomato-novel",
        name: expect.any(String),
        summary: expect.stringContaining("番茄小说"),
        count: 17,
      },
    ],
    search({ service: "tomato_novel", limit: 50 }, access),
    search({ tool: "tomato-novel.search_books", detail: true }, access)
      .items[0],
    search({ limit: 1 }, access),
    search({ service: "bilibili", limit: 50 }, access),
    search({ tool: "tomato-novel.get_book", detail: true }, access).items[0],
    search({ service: "netease-music", limit: 50 }, access),
  ]);
  expect(invoke).not.toHaveBeenCalled();
  await script(
    "for(let i=0;i<20;i++)hub.api();for(let i=0;i<16;i++)await hub.tomato_novel.search_books()",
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
      scope({ "netease-music": { enabled: false } }),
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
it("exports only returned handles in first-use order and rejects forged handles", async () => {
  const content = Array.from({ length: 9 }, (_, i) => ({
    type: "image",
    mimeType: "image/png",
    data: btoa(String(i)),
  }));
  const script = (code: string) =>
    execute(
      "const {images:i}=await hub.tomato_novel.search_books();" + code,
      async () => Response.json({ result: { content } }),
    );
  expect(
    (await script("console.log(i[0]);return i[0].$media")).content,
  ).toHaveLength(1);
  expect((await script("return [i[2],i[0],i[2]]")).content.slice(1)).toEqual([
    content[2],
    content[0],
  ]);
  await expect(script("return i")).rejects.toMatchObject({
    code: "RESULT_TOO_LARGE",
  });
  await expect(script("return {...i[0],size_bytes:900}")).rejects.toMatchObject(
    { code: "INVALID_ARGUMENTS" },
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
    const tool = "tomato-novel.search_books";
    const result = execute(
      "const f=()=>hub.tomato_novel.search_books({private:'SECRET'});await f();" +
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
        `const f=hub.tomato_novel.search_books;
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
      "const f=hub.tomato_novel.search_books;await Promise.allSettled([f(),f(),f(),f(),f()])",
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
    `
    const f=hub.tomato_novel.search_books;
    try{await f({fail:true})}catch(e){console.warn(e.message)}
    const pair=await Promise.allSettled([f(null),f({plain:true})]);
    console.info("one");console.error("two");print("three");
    const data=await f();
    const raw=await hub.raw.tomato_novel.search_books();
    return [pair[0].status,pair[1].value,data,raw.content[0].text,raw.content[1]]
  `,
    invoke,
  );
  expect(r.structuredContent).toEqual({
    value: [
      "rejected",
      "plain",
      {
        id: 7,
        images: [expect.objectContaining({ kind: "image", content_index: 1 })],
      },
      '{"id":3}',
      expect.objectContaining({ content_index: 2 }),
    ],
    logs: [
      "tomato-novel.search_books: NOT_FOUND: item not found; check the identifier.",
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
  const call = "await hub.tomato_novel.search_books()";
  await expect(execute(call, invoke)).rejects.toThrow(
    /^tomato-novel.search_books: INVALID_ARGUMENTS: [^\n]{1,140}$/,
  );
  const caught = await execute(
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
      "try{await hub.ai.transcribe_audio({})}catch{}return 1",
      async () => reply,
    ),
  ).rejects.toThrow("BUSY");
});
it("never lets guest catches swallow policy failures, interrupts or cancellation", async () => {
  const code = "try{await hub.tomato_novel.search_books()}catch{}return 1";
  for (const [expected, reply] of [
    ["RATE_LIMITED", new Response(null, { status: 429 })],
    [
      "MAINTENANCE",
      Response.json({ error: { code: 503, message: "maintenance" } }),
    ],
  ] as const) {
    await expect(execute(code, async () => reply)).rejects.toThrow(expected);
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
  for (const e of catalog)
    for (const tool of e.tools) {
      const invoke = vi.fn(async () =>
        Response.json({ result: { content: [] } }),
      );
      await execute(
        "return hub." + e.slug.replaceAll("-", "_") + "." + tool.name + "({})",
        invoke,
      );
      expect(invoke).toHaveBeenCalledWith(
        e,
        tool.name,
        {},
        expect.any(AbortSignal),
        undefined,
      );
    }
});

it.each(["BUSY", "TIMEOUT", "LIMIT_EXCEEDED"])(
  "never replays a write after %s",
  async (code) => {
    const abort = new AbortController();
    const invoke = vi.fn(async (_entry: unknown, tool: string) => {
      if (tool === "put_file")
        return Response.json({
          result: {
            content:
              code === "LIMIT_EXCEEDED"
                ? Array(17).fill({
                    type: "image",
                    mimeType: "image/jpeg",
                    data: "YQ==",
                  })
                : [],
          },
        });
      if (code === "TIMEOUT") abort.abort();
      return Response.json(
        { code: "BUSY", retry_after_seconds: 1 },
        { status: 429 },
      );
    });
    await expect(
      execute(
        'await hub.files.put_file({name:"x",content:"test"});return hub.files.list_files({})',
        invoke,
        undefined,
        abort.signal,
      ),
    ).rejects.toMatchObject({
      code,
      replaySafe: false,
      receipt: {
        succeeded: 1,
        failed: code === "BUSY" ? 1 : 0,
        unconfirmed: code === "TIMEOUT" ? 1 : 0,
      },
    });
    expect(
      invoke.mock.calls.filter(([, tool]) => tool === "put_file"),
    ).toHaveLength(1);
  },
);

it("freezes the failure receipt before a concurrent write settles", async ({
  onTestFinished,
}) => {
  const { DB } = fixture();
  const spy = vi
    .spyOn(adapters, "files")
    .mockImplementation(async ({ tool, signal }) => {
      if (tool === "put_file") {
        await new Promise<void>((resolve) =>
          signal.addEventListener("abort", () => resolve(), { once: true }),
        );
        return Response.json({ result: { content: [] } });
      }
      return Response.json(
        { code: "BUSY", retry_after_seconds: 2 },
        { status: 429 },
      );
    });
  onTestFinished(() => {
    spy.mockRestore();
  });
  const response = await gateway.fetch(
    new Request("https://mcp.isok.dev/mcp", {
      method: "POST",
      headers: auth,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "run_code",
          arguments: {
            code: 'return Promise.all([hub.files.put_file({name:"a",content:"ok"}),hub.files.list_files({})])',
          },
        },
      }),
    }),
    { DB } as Env,
    ctx,
  );
  const { result } = await response.json<any>();
  const failure = JSON.parse(result.content[0].text);
  expect(failure).toMatchObject({
    code: "BUSY",
    retryable: false,
    receipt: {
      started: 2,
      succeeded: 0,
      failed: 1,
      unconfirmed: 1,
      calls: [
        { tool: "files.put_file", status: "unconfirmed", code: "INTERRUPTED" },
        { tool: "files.list_files", status: "failed", code: "BUSY" },
      ],
    },
  });
  expect(failure).not.toHaveProperty("retry_after_seconds");
  expect(spy).toHaveBeenCalledTimes(2);
});
