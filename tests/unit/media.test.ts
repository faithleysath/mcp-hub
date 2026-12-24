import { keyterms, segments } from "../../gateway/features/scribe";
import { toToolSchema } from "../../shared/mcp";
import { fixture } from "./db";
import { lookup } from "../../gateway/policy/cache";
import { media } from "../../shared/policy";
import { build } from "esbuild";
import { it, expect, vi, afterEach } from "vitest";
import {
  analyse,
  canvas,
  feature,
  timeline,
} from "../../servers/bilibili/vision";
import { get } from "node:https";
import { readFileSync, writeFileSync } from "node:fs";
import {
  allowance,
  Busy,
  matches,
  Reader,
  sidx,
} from "../../servers/bilibili/stream";
import { blocks, mediaCall } from "../../gateway/features/media";
import type { Env } from "../../gateway/router";

vi.mock("node:https", () => ({ get: vi.fn() }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return {
    ...(await original<typeof import("node:fs")>()),
    existsSync: () => true,
    readFileSync: vi.fn((file: string) =>
      String(file).endsWith("0001_init.sql")
        ? fs.readFileSync(file, "utf8")
        : undefined,
    ),
    writeFileSync: vi.fn(),
    renameSync: vi.fn(),
  };
});

afterEach(() => vi.unstubAllGlobals());
it("reads real index times and avoids a single transition flash", () => {
  expect(timeline([0, 0, 5, 15, 20])).toEqual([0, 5, 15, 20]);
  const f = [0, 0, 0, 255, 135, 135, 135, 0, 0, 0].map((v, i) => {
    const img = canvas(64, 36);
    img.data.fill(v);
    return feature(img, i * 5);
  });
  const { chosen, peaks, segments } = analyse(f, 4);
  expect(chosen.map((x) => x.time)).not.toContain(15);
  expect(peaks.length).toBeGreaterThan(0);
  expect(segments.at(-1)?.layout).toEqual(segments[0].layout);
});
it("computes identical peaks on repeated analysis of a flash", () => {
  const frames = [0, 0, 255, 0, 0].map((v, i) => {
    const img = canvas(64, 36);
    img.data.fill(v);
    return feature(img, i * 5);
  });
  const first = analyse(frames, 3).peaks;
  expect(analyse(frames, 3).peaks).toEqual(first);
});
it("bundles WASM and renders a bounded overview without Canvas", async () => {
  const b = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `
 import {pack,unpack} from "./servers/bilibili/jpeg"
 import {sheet,feature,canvas} from "./servers/bilibili/vision"
 module.exports=async()=>{const f=Array.from({length:12},(_,i)=>feature(canvas(192,108),i*5))
 const buf=await pack(sheet(f,f,208),65)
 return [buf.length,(await unpack(buf)).width]}`,
    },
    platform: "node",
    target: "node24",
    bundle: true,
    write: false,
    loader: { ".wasm": "binary" },
    define: { "import.meta.url": JSON.stringify("file:///test.cjs") },
  });
  const m = { exports: null as any };
  const { createRequire } = await import("node:module");
  new Function("module", "require", "__dirname", b.outputFiles[0].text)(
    m,
    createRequire(import.meta.url),
    process.cwd(),
  );
  const [n, w] = await m.exports();
  expect(n).toBeLessThan(80000);
  expect(w).toBe(832);
});
it("rejects unbounded responses and respects the UTC byte ceiling", () => {
  expect(matches(200, "bytes 0-19/40", 0, 19)).toBe(false);
  expect(matches(206, "bytes 0-18/40", 0, 19)).toBe(false);
  expect(matches(206, "bytes 0-19/40", 0, 19)).toBe(true);
  expect(allowance(media.bytes - 1, 1)).toBe(100 * 1024 ** 3);
  expect(() => allowance(media.bytes, 1)).toThrow();
  const b = Buffer.alloc(44);
  b.write("sidx", 4);
  b.writeUInt32BE(1000, 16);
  b.writeUInt16BE(1, 30);
  b.writeUInt32BE(500, 32);
  b.writeUInt32BE(5000, 36);
  expect(sidx(b, 0)).toEqual([{ time: 0, end: 5, offset: 44, length: 500 }]);
});
it("counts the overflowing chunk, stops the stream and refuses further reads", async () => {
  const day = Math.floor(Date.now() / 86400000);
  let state = JSON.stringify({ day, n: media.bytes - 4 });
  vi.mocked(readFileSync).mockImplementation(() => state);
  vi.mocked(writeFileSync).mockImplementation((_, data) => {
    state = String(data);
  });
  const destroy = vi.fn();
  vi.mocked(get).mockImplementation(((
    _url: string,
    _options: object,
    respond: Function,
  ) => {
    respond({
      statusCode: 200,
      headers: {},
      destroy,
      async *[Symbol.asyncIterator]() {
        yield Buffer.alloc(3);
        yield Buffer.alloc(3);
        yield Buffer.alloc(8);
      },
    });
    return { on: vi.fn() };
  }) as unknown as typeof get);
  const reader = new Reader(Date.now() + 5000);
  const url = "https://api.bilibili.com/test";
  await expect(reader.read(url, 4)).rejects.toThrow();
  expect(destroy).toHaveBeenCalledOnce();
  expect(JSON.parse(state).n).toBe(media.bytes + 2);
  await expect(reader.read(url, 1)).rejects.toThrow(Busy);
  expect(get).toHaveBeenCalledOnce();
});

import { Ajv2020 } from "ajv/dist/2020.js";
import { tools } from "../../servers/bilibili/tools";
const schemas = tools.map(toToolSchema);
const cacheKey = "elevenlabs:scribe_v3:bili:v3:9:auto:1";
function asrFixture() {
  const meta = {
    start: 63,
    end: 105,

    video: "BV1xx411c7mD",
    cid: "9",
    duration: 120,
    title: "",
    part: 1,
  };
  expect(blocks({ ...meta, start: 64 })).toEqual([60]);
  expect(blocks({ ...meta, end: 121 })).toEqual([60, 120]);
  const db = fixture().DB,
    run = vi.fn(async (_init: RequestInit) =>
      Response.json({
        text: "你好",
        words: [{ type: "word", start: 6, end: 10, text: "你好" }],
      }),
    );
  const env = {
    ELEVENLABS_API_KEY: "fixture",
    BILIBILI_ORIGIN_KEY: "test",
  } as unknown as Env;
  env.DB = db;
  let fail = false;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) =>
    url.endsWith("/audio")
      ? new Response(new Uint8Array([1]), {
          status: fail ? 502 : 200,
          headers: { "Content-Type": "audio/mpeg" },
        })
      : url === "https://api.elevenlabs.io/v1/speech-to-text"
        ? run(init)
        : Response.json({
            ...meta,
            source: "asr",
            language: JSON.parse(init.body as string).args.language,
          }),
  );
  const call = async (language?: string) =>
    (
      await mediaCall(
        env,
        1,
        "transcript",
        { video: meta.video, start: meta.start, duration: 42, language },
        new AbortController().signal,
      )
    ).json<any>();
  return {
    meta,
    env,
    db,
    run,
    call,
    audioFailure: (failed: boolean) => (fail = failed),
  };
}
it("persists the first block even when the second fails", async () => {
  const { meta, call, run, db } = asrFixture();
  meta.start = 20;
  meta.end = 62;
  run
    .mockResolvedValueOnce(Response.json({ text: "", words: [] }))
    .mockResolvedValueOnce(new Response(null, { status: 502 }));
  expect((await call()).result.isError).toBe(true);
  expect(
    (await db.prepare("SELECT * FROM ai_cache").all()).results,
  ).toHaveLength(1);
  expect((await call()).result.structuredContent.source).toBe("asr");
  expect(run).toHaveBeenCalledTimes(3);
});
it.each([
  ["甲", 2],
  ["甲。", 2],
  ["甲", 10.94],
])("rejects reversed times after %s at %s", async (text, start) => {
  const { call, db, run } = asrFixture();
  run.mockResolvedValueOnce(
    Response.json({
      text: text + "乙",
      words: [
        { type: "word", text, start: 10, end: 11 },
        { type: "word", text: "乙", start, end: start + 1 },
      ],
    }),
  );
  expect(JSON.parse((await call()).result.content[0].text).code).toBe(
    "INVALID_RESPONSE",
  );
  expect(await lookup(db, [cacheKey])).toEqual([]);
});
it("allows slight overlap", () => {
  expect(
    segments(
      {
        text: "甲乙",
        words: [
          { type: "word", text: "甲", start: 10, end: 11 },
          { type: "word", text: "乙", start: 10.98, end: 12 },
        ],
      },
      0,
      60,
    ),
  ).toEqual([{ text: "甲乙", start: 10, end: 12 }]);
});
it.each(["zz", "eng", "zho"])("rejects %s before origin", async (language) => {
  const { call, run } = asrFixture();
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  expect(JSON.parse((await call(language)).result.content[0].text).code).toBe(
    "INVALID_ARGUMENTS",
  );
  expect(fetcher).not.toHaveBeenCalled();
  expect(run).not.toHaveBeenCalled();
});
it("returns both transcribed blocks even when no segment overlaps the window", async () => {
  const { meta, call, run } = asrFixture();
  meta.start = 20;
  meta.end = 62;
  expect((await call()).result.structuredContent).toMatchObject({
    source: "asr",
    segments: [],
    freshness: { cached: false },
  });
  expect(run).toHaveBeenCalledTimes(2);
});
it.each([
  {},
  { text: "" },
  { words: [] },
  { text: "hello", words: [] },
  ...[
    {},
    { start: -1, end: 0 },
    { start: 2, end: 1 },
    { start: 1, end: 63 },
  ].map((times) => ({
    text: "hi",
    words: [{ type: "word", text: "hi", ...times }],
  })),
])("rejects malformed response %o", async (raw) => {
  const { call, run, db } = asrFixture();
  run.mockResolvedValueOnce(Response.json(raw));
  expect((await call()).result.isError).toBe(true);
  expect(await lookup(db, [cacheKey])).toEqual([]);
});
it("stores a silent minute and hits the cache on repeat", async () => {
  const { call, run, db } = asrFixture();
  run.mockResolvedValueOnce(Response.json({ text: "", words: [] }));
  expect((await call()).result.structuredContent).toMatchObject({
    segments: [],
    freshness: { cached: false },
  });
  expect((await lookup(db, [cacheKey]))[0].value).toEqual([]);
  expect((await call()).result.structuredContent).toMatchObject({
    segments: [],
    freshness: { cached: true },
  });
  expect(run).toHaveBeenCalledOnce();
});
it("coordinates bounded audio, singleflight, failures and absolute aligned cached segments", async () => {
  const { call, run, db, audioFailure } = asrFixture();
  const expectFailure = async () => {
    expect((await call()).result.isError).toBe(true);
    expect(await lookup(db, [cacheKey])).toEqual([]);
  };
  audioFailure(true);
  await expectFailure();
  audioFailure(false);
  run.mockRejectedValueOnce(Error("timeout"));
  await expectFailure();
  run.mockClear();
  const results = await Promise.all([call(), call()]);
  const a = results.find((r) => !r.result.isError);
  expect(
    JSON.parse(results.find((r) => r.result.isError).result.content[0].text)
      .code,
  ).toBe("BUSY");
  expect(a.result.structuredContent).toEqual(
    JSON.parse(a.result.content[0].text),
  );
  const schema = schemas.find((s) => s.name === "get_transcript")!.outputSchema;
  expect(
    new Ajv2020({ strict: false }).validate(schema, a.result.structuredContent),
  ).toBe(true);
  expect(a.result.structuredContent.segments[0].start).toBe(66);
  const hit = JSON.parse((await call()).result.content[0].text);
  expect(hit.freshness).toMatchObject({ cached: true, ttl_sec: 86400 });
  expect(hit).not.toHaveProperty("cached");
  expect((await lookup(db, [cacheKey]))[0].expires - 86400000).toBe(
    Date.parse(hit.freshness.fetched_at),
  );
  expect(run).toHaveBeenCalledTimes(1);
});

it("sends native multipart and sends the full tail with keyterms", async () => {
  const { meta, call, run } = asrFixture();
  meta.title = "OpenAI openai 量子计算";
  meta.duration = 105;
  await call("zh");
  const init = run.mock.calls[0][0],
    body = init.body as FormData;
  expect(init.redirect).toBe("manual");
  expect(init.signal).toBeTruthy();
  expect(init.headers).toEqual({ "xi-api-key": "fixture" });
  expect(Object.fromEntries(body.entries())).toMatchObject({
    model_id: "scribe_v3",
    tag_audio_events: "false",
    diarize: "false",
    timestamps_granularity: "word",
    language_code: "zh",
  });
  expect(body.get("file")).toMatchObject({
    type: "audio/mpeg",
    name: "chunk.mp3",
  });
  expect(body.getAll("keyterms")).toEqual(["OpenAI", "量子计算"]);
  expect(body.has("secondary_language_codes")).toBe(false);
  await call();
  const auto = run.mock.calls[1][0].body as FormData;
  expect(auto.has("language_code")).toBe(false);
});
it("omits empty hints and auto language", async () => {
  const { call, run } = asrFixture();
  await call("auto");
  const body = run.mock.calls[0][0].body as FormData;
  expect(body.has("language_code")).toBe(false);
  expect(body.has("keyterms")).toBe(false);
  expect(
    keyterms(
      [],
      [
        "a<b",
        "a\\b",
        "a\nb",
        "[x]",
        "one two three four five six",
        "a".repeat(51),
      ],
    ),
  ).toEqual([]);
  expect(
    keyterms(
      [],
      Array.from({ length: 40 }, (_, i) => "Term" + i),
    ),
  ).toHaveLength(30);
});
it("preserves spacing, skips events and rounds absolute times", () => {
  const word = (text: string, start: number, end: number) => ({
    text,
    type: "word",
    start,
    end,
  });
  expect(
    segments(
      {
        text: "你好World News!尾",
        words: [
          word("你", 0.123, 0.3),
          word("好", 0.3, 0.6),
          { type: "audio_event", text: "music" },
          word("World", 0.6, 1),
          { type: "spacing", text: " " },
          word("News!", 1, 1.999),
          word("尾", 2, 3),
        ],
      },
      60,
      60,
    ),
  ).toEqual([
    { text: "你好World News!", start: 60.12, end: 62 },
    { text: "尾", start: 62, end: 63 },
  ]);
});
it.each([
  [400, "INVALID_ARGUMENTS"],
  [401, "TOOL_NOT_ALLOWED"],
  [402, "TOOL_UNAVAILABLE"],
  [403, "TOOL_NOT_ALLOWED"],
  [413, "LIMIT_EXCEEDED"],
  [422, "INVALID_ARGUMENTS"],
  [429, "RATE_LIMITED"],
  [500, "REQUEST_FAILED"],
  [502, "REQUEST_FAILED"],
  [503, "MAINTENANCE"],
  [504, "TIMEOUT"],
] as const)("maps %i without caching failures", async (status, code) => {
  const { meta, call, run, db } = asrFixture();
  meta.start = 20;
  meta.end = 62;
  run.mockResolvedValueOnce(
    Response.json(
      { detail: { code: "test" } },
      { status, headers: { "Retry-After": "90" } },
    ),
  );
  const error = JSON.parse((await call()).result.content[0].text);
  expect(error).toMatchObject({
    code,
    retryable: status === 429 || status >= 500,
  });
  expect(await lookup(db, [cacheKey])).toEqual([]);
  if (status === 429) expect(error.retry_after_seconds).toBe(90);
  expect(run).toHaveBeenCalledOnce();
});
it("maps structured concurrency errors with HTTP-date backoff", async () => {
  const { call, run } = asrFixture();
  run.mockResolvedValueOnce(
    Response.json(
      { detail: { code: "concurrent_limit_exceeded" } },
      {
        status: 429,
        headers: { "Retry-After": new Date(Date.now() + 120000).toUTCString() },
      },
    ),
  );
  expect(JSON.parse((await call()).result.content[0].text)).toMatchObject({
    code: "BUSY",
    retryable: true,
    retry_after_seconds: 120,
  });
});
it("rejects malformed JSON and never publishes it", async () => {
  const { call, run, db } = asrFixture();
  run.mockResolvedValueOnce(new Response("{"));
  expect(JSON.parse((await call()).result.content[0].text).code).toBe(
    "INVALID_RESPONSE",
  );
  expect(await lookup(db, [cacheKey])).toEqual([]);
});
it("fails closed without a key", async () => {
  const { env, call, run } = asrFixture();
  delete env.ELEVENLABS_API_KEY;
  expect((await call()).result.isError).toBe(true);
  expect(run).not.toHaveBeenCalled();
});
