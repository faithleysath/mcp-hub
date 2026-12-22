import { limiterFixture } from "../unit/limit-fixture";
import { Ajv } from "ajv";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { it, expect, vi, afterEach } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import gateway, { type Env } from "../../gateway/router";
import { Budget, reviewCost } from "../../gateway/policy/ledger";
import { prompt } from "../../gateway/features/review";
import { UsageSnapshot } from "../../gateway/features/usage";
import { run as execute, search, strip } from "../../gateway/codemode";
import { scope } from "../../gateway/mcp/scope";
import { quickjs } from "../../gateway/codemode/quickjs";
import { catalog } from "../../catalog";
import { aiBudget, media } from "../../shared/policy";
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
  quickjs.run(code, async () => "{}", AbortSignal.timeout(25000), { x: ["y"] });
it("isolates code, interrupts loops, bounds fanout and output", async () => {
  await expect(run("while(true){}")).rejects.toThrow("interrupted");
  await expect(
    run(
      "return [typeof fetch,typeof setTimeout,typeof eval,typeof Function,typeof (async()=>{}).constructor]",
    ),
  ).resolves.toEqual({ value: Array(5).fill("undefined"), logs: [] });
  await expect(run("print('x'.repeat(17000))")).rejects.toThrow();
  await expect(run("for(let i=0;i<7;i++)await hub.x.y()")).rejects.toThrow(
    "limit",
  );

  await expect(
    run("globalThis.n=1;return await Promise.all([hub.x.y(),hub.x.y()])"),
  ).resolves.toEqual({ value: [{}, {}], logs: [] });
  await expect(run("return typeof n")).resolves.toEqual({
    value: "undefined",
    logs: [],
  });
});
it("queues six concurrent requests behind two host slots", async () => {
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
  expect(peak).toBe(2);
  expect(result.value).toEqual([0, 1, 2, 3, 4, 5]);
});
it.each([
  ["番茄 目录", "get_book_directory"],
  ["番茄小说 目录", "get_book_directory"],
  ["哔哩哔哩 字幕", "bili_transcript"],
  ["B站 字幕", "bili_transcript"],
  ["网易云 歌词", "netease_lyrics"],
  ["听书 get_book_directory", "get_book_directory"],
  ["定点截帧 bili_resolve", "bili_resolve"],
])("discovers %s", (query, name) => {
  expect(
    search({ query }).tools.some((t) => t.signature.includes("." + name + "(")),
  ).toBe(true);
});
it("ranks exact names and titles first, paging stable ties by count and UTF-8 bytes", () => {
  expect(
    search({ query: "GET-CHAPTER-DIGEST", detail: true, limit: 1 }).tools[0]
      .name,
  ).toBe("get_chapter_digest");
  const page = search({ query: "搜索", detail: true, limit: 3 });
  expect(page.tools.map((t) => t.name)).toEqual([
    "search_works",
    "bili_search",
    "netease_search",
  ]);
  expect(
    search({ query: "搜索", detail: true, cursor: page.nextCursor }).tools.map(
      (t) => t.name,
    ),
  ).toEqual(["get_hot_search", "bili_hot_search"]);
  expect(search({ query: "bilibili" })).toEqual(
    search({ service: "bilibili" }),
  );
  const first = search({ limit: 50 });
  expect(first.tools.length).toBeLessThan(50);
  expect(first.tools.length).toBeGreaterThan(0);
  expect(Buffer.byteLength(JSON.stringify(first))).toBeLessThanOrEqual(12288);
  const second = search({ limit: 50, cursor: first.nextCursor });
  expect(
    [...first.tools, ...second.tools].map((t) => t.signature.split("(")[0]),
  ).toEqual(
    catalog.flatMap((e) =>
      e.tools.map((t) => "hub." + e.slug.replaceAll("-", "_") + "." + t.name),
    ),
  );
  expect(second).not.toHaveProperty("nextCursor");
  for (const cursor of ["", "00", "-1", "52", " 1", "2.5", "1e3", 1])
    expect(() => search({ cursor })).toThrow(/cursor/);
  for (const limit of [0, 51, 1.1, "1"])
    expect(() => search({ limit })).toThrow(/limit/);
});
it("renders nullable JSON Schema type arrays as unions", () => {
  const rank = search({ tool: "get_rank_board" }).tools[0].signature;
  expect(rank).toContain("rank_name:string|null");
  expect(rank).toContain("next_offset?:number|null");
  expect(search({ tool: "get_category_results" }).tools[0].signature).toContain(
    "next_cursor:string|null",
  );
});
it("discovers compact definitions and limits attachments", () => {
  const found = [];
  let cursor: string | undefined;
  do {
    const page = search({ detail: true, limit: 50, cursor });
    expect(page.total).toBe(51);
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(24576);
    expect(page.tools.length).toBeGreaterThan(0);
    found.push(...page.tools);
    cursor = page.nextCursor;
    if (cursor) expect(cursor).toBe(String(found.length));
  } while (cursor);
  expect(found).toHaveLength(51);
  for (const t of found) {
    expect(t.description?.trim()).toBeTruthy();
    expect(t.outputSchema?.type).toBe("object");
    expect(t.signature).not.toContain("Promise<unknown>");
  }
  expect(JSON.stringify(found)).not.toMatch(
    /\$schema|9007199254740991|string\|string/,
  );
  expect(search({ tool: "bili_resolve" }).tools[0].signature).toContain(
    "input:string|number",
  );
  expect(search({ query: "zzzz_missing" }).notice).toContain("service enum");
  expect(
    search({ query: "get_chapter_digests", detail: true }).tools,
  ).toContainEqual(expect.objectContaining({ name: "get_chapter_digests" }));
  expect(found.map((t: any) => t.name).sort()).toEqual(
    catalog.flatMap((e) => e.tools.map((t) => t.name)).sort(),
  );
  const images: any[] = [];
  const json = strip(
    {
      content: [
        ...Array(6).fill({
          type: "image",
          mimeType: "image/jpeg",
          data: "SECRET",
        }),
        { type: "text", text: "text" },
      ],
    },
    images,
  );
  expect(images).toHaveLength(4);
  expect(json).toContain("images");
  expect(json).not.toContain("SECRET");
  expect(Buffer.byteLength(json)).toBeLessThanOrEqual(65536);
});
it("SDK handshake, shared IP pipeline, images, notification and feedback isolation", async () => {
  const limit = vi.fn(async () => ({ success: true })),
    writeDataPoint = vi.fn();
  const ledger = vi.fn(async (url: string) =>
    Response.json(url.endsWith("/code") ? true : { ok: true }),
  );
  const env = {
    IP_SALT: "local",
    EDGE_IP_GUARD: { limit },
    LIMITER: { ...limiterFixture },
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
    page: 1,
    duration: 30,
    source: "videoshot",
    cached: false,
    coverage: { start: 0, end: 30, complete: true },
    sampling: { count: 1, method: "index" },
    segments: [{ start: 0, end: 30, layout: "A" }],
    peaks: [],
    frames: [{ time: 0, edge_density: 0 }],
  };
  const origin = vi.fn(async () =>
    Response.json({
      structuredContent: overview,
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
  for (const t of listed) {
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
    expect(result.total).toBe(51);
    expect(result.nextCursor).toBe(String(result.tools.length));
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
    tools: [
      {
        signature: expect.stringMatching(/Promise<.*pending_item_ids/),
        outputSchema: { type: "object" },
      },
    ],
  });
  expect(search({ query: "tomato-novel bili_video" }).tools).toEqual([]);
  expect(listed.map((t) => t.name)).toEqual([
    "search_tools",
    "run_code",
    "submit_feedback",
  ]);
  expect(listed[1].description).toContain("catch ToolError with try/catch");
  const invoke = (code: string) =>
    client.callTool({ name: "run_code", arguments: { code } });
  for (const [code, reason] of [
    ["你".repeat(2800), "Code exceeds 8 KiB"],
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
    "await hub.tomato_novel.get_hot_search();return await hub.call('bilibili','bili_overview',{})",
  );
  expect(result.content).toEqual([
    {
      type: "text",
      text: JSON.stringify({
        value: {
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
  expect(ledger).toHaveBeenCalledWith(
    "https://internal/media",
    expect.anything(),
  );
  await Promise.all(waits);
  expect(writeDataPoint.mock.calls.map(([p]) => p.blobs[0])).toEqual(
    expect.arrayContaining(["hub", "tomato-novel", "bilibili"]),
  );
  expect(
    (await invoke("return hub.bilibili.submit_feedback({})")).isError,
  ).toBe(true);
  env.LIMITER.get = vi
    .fn()
    .mockReturnValueOnce(limiterFixture.get())
    .mockReturnValueOnce({ fetch: async () => Response.json(10) })
    .mockImplementation(limiterFixture.get);
  expect((await invoke("return hub.bilibili.bili_overview()")).isError).toBe(
    true,
  );
  expect(origin).toHaveBeenCalledTimes(1);
  ledger
    .mockResolvedValueOnce(Response.json(true))
    .mockResolvedValueOnce(new Response(null, { status: 503 }));
  expect((await invoke("return hub.bilibili.bili_frames()")).isError).toBe(
    true,
  );
  expect(origin).toHaveBeenCalledTimes(1);
  ledger.mockResolvedValueOnce(Response.json(false));
  expect((await invoke("return 1")).isError).toBe(true);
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
    search({}, access).tools,
    search({ detail: true }, access).tools[0],
    search({}, access),
    [],
    null,
    [],
  ]);
  expect(invoke).not.toHaveBeenCalled();
  await script(
    "for(let i=0;i<12;i++)hub.api();for(let i=0;i<6;i++)await hub.tomato_novel.get_hot_search()",
  );
  expect(invoke).toHaveBeenCalledTimes(6);
  await expect(
    script("try{for(let i=0;i<13;i++)hub.api()}catch{}"),
  ).rejects.toThrow(/12 queries/);
  await expect(script("hub.api({unknown:1})")).rejects.toThrow(
    /Invalid search/,
  );
});
it("keeps chosen image indices in guest order and rejects bad selections", async () => {
  const content = Array.from({ length: 5 }, (_, i) => ({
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
  expect((await script("")).content.slice(1)).toEqual(content.slice(0, 4));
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
    "[4]",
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
          { tool, status: "failed", code: "RATE_LIMITED", retryAfter: 17 },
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
         const first=f(); f(); f(); f();
         ${awaitFirst ? "await first;" : ""}
         throw new Error("stop")`,
        invoke,
      ),
    ).rejects.toMatchObject({
      message: expect.stringContaining("Script threw"),
      receipt: {
        started: 2,
        succeeded: awaitFirst ? 1 : 0,
        failed: 0,
        unconfirmed: awaitFirst ? 1 : 2,
        calls: [
          awaitFirst
            ? { status: "succeeded" }
            : { status: "unconfirmed", code: "INTERRUPTED" },
          { status: "unconfirmed", code: "INTERRUPTED" },
        ],
      },
    });
    expect(invoke).toHaveBeenCalledTimes(2);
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
      "const f=hub.tomato_novel.get_hot_search;await Promise.allSettled([f(),f(),f()])",
      invoke,
    ),
  ).rejects.toMatchObject({
    receipt: {
      started: 2,
      succeeded: 0,
      failed: 1,
      unconfirmed: 1,
      calls: [
        { status: "failed", code: "MAINTENANCE" },
        { status: "unconfirmed", code: "INTERRUPTED" },
      ],
    },
  });
  expect(invoke).toHaveBeenCalledTimes(2);
});
it("unwraps structured, text and image results, preserves raw and rejects only business failures", async () => {
  const invoke = vi.fn(async (_e: unknown, _name: string, args: any) => {
    const text = (text: string) => ({ type: "text", text });
    const result = args.fail
      ? { isError: true, content: [text("item not found")] }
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
      content: [{ type: "text", text: "转写正在使用中，请稍后再试" }],
    },
  });
  await expect(
    execute(
      sandboxEnv,
      "ip",
      "try{await hub.bilibili.bili_transcript({})}catch{}return 1",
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
          content: [{ type: "text", text: "业务 AI 额度已用完" }],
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
    "for(let i=0;i<7;i++)await hub.x.y()",
    "await Promise.allSettled(Array.from({length:7},()=>hub.x.y()))",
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
it("reserves review and run_code budgets atomically", () => {
  const b = new Budget(storage()),
    now = 1;
  const input = prompt("内容", []);
  expect(reviewCost(input)).toBeGreaterThan(reviewCost(input, true));
  expect(b.reserve("review", {} as any, undefined, now, 3000)).toBe(true);
  expect(b.reserve("review", {} as any, undefined, now, 1)).toBe(false);
  expect(b.remaining(now).ai).toBe(49);
  expect(media.asr.total * media.asr.perMinute + aiBudget.review).toBe(
    aiBudget.total,
  );
  for (let i = 0; i < 11; i++) expect(b.code("ip", now)).toBe(i < 10);
});
it("redacts usage, coalesces refresh, serves stale, rejects query before cache", async () => {
  vi.useFakeTimers();
  const row = {
    slug: "bilibili",
    tool: "bili_video",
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
        { ...row, tool: "bili_search", calls: 4 },
      ],
    })
    .mockRejectedValue(Error());
  const store = storage(),
    snap = new UsageSnapshot(store.sql, { query } as any);
  const [res] = await Promise.all([snap.get(), snap.get()]);
  expect(await res.json()).toEqual({ bilibili: { bili_video: 5 } });
  expect(query).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(900001);
  expect(await (await snap.get()).json()).toEqual({
    bilibili: { bili_video: 5 },
  });
  await new UsageSnapshot(store.sql, { query } as any).get();
  expect(query).toHaveBeenCalledTimes(2);
  const match = vi.fn(),
    put = vi.fn(async () => {});
  vi.stubGlobal("caches", { default: { match, put } });
  const get = (suffix: string) =>
    gateway.fetch(
      new Request("https://mcp.isok.dev/api/usage" + suffix),
      {
        LEDGER: {
          get: () => ({ fetch: () => snap.get() }),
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
  match.mockResolvedValueOnce(
    Response.json(
      {},
      { headers: { "Cache-Control": "public, max-age=14400, s-maxage=600" } },
    ),
  );
  expect((await get("")).headers.get("Cache-Control")).toBe(
    "public, max-age=300, s-maxage=600",
  );
  expect(put).toHaveBeenCalledTimes(1);
});
