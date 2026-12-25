import { ai } from "../../gateway/features/ai";
import type { Env } from "../../gateway/env";
import { segments } from "../../gateway/features/scribe";
import { toToolSchema } from "../../shared/mcp";
import { fixture } from "./db";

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
import { adapters } from "../../gateway/adapters";
import { audioFixture } from "./private-audio";

it("rejects unknown AI tools without invoking a model", async () => {
  const run = vi.fn();
  await expect(
    ai(
      { AI: { run } } as unknown as Env,
      "unknown",
      {},
      [],
      AbortSignal.timeout(1000),
    ),
  ).rejects.toMatchObject({ code: "TOOL_NOT_ALLOWED" });
  expect(run).not.toHaveBeenCalled();
});
vi.mock("node:https", () => ({ get: vi.fn() }));
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return {
    ...(await original<typeof import("node:fs")>()),
    existsSync: () => true,
    readFileSync: vi.fn((file: string) =>
      String(file).endsWith(".sql") ? fs.readFileSync(file, "utf8") : undefined,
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

function asrFixture() {
  const { DB: db } = fixture();
  const meta = { terms: [] as string[], duration: 120, start: 63, end: 105 };
  const env = audioFixture(db);
  const run = vi.fn(async (_init: RequestInit) =>
    Response.json({
      text: "你好",
      words: [{ type: "word", start: 6, end: 10, text: "你好" }],
    }),
  );
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) =>
    url.endsWith("/speech-to-text")
      ? run(init)
      : Response.json({ duration: meta.duration, data: "YQ==" }),
  );
  const call = async (language?: string) =>
    (
      await adapters.ai({
        env,
        id: 1,
        tool: "transcribe_audio",
        data: {
          params: {
            arguments: {
              file_id: env.file_id,
              start_sec: meta.start,
              duration_sec: 42,
              language,
              keyterms: meta.terms,
            },
          },
        },
        signal: AbortSignal.timeout(5000),
      } as any)
    ).json<any>();
  return { call, run, meta, env, db };
}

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
it("returns a resumable speech window and releases the global lease", async () => {
  const { call, db } = asrFixture();
  expect((await call()).result.structuredContent).toMatchObject({
    next_offset_sec: 105,
    segments: [{ start: 69, end: 73, text: "你好" }],
  });
  expect(await db.prepare("SELECT * FROM leases").first()).toBeNull();
});
it("sends native multipart and sends the full tail with keyterms", async () => {
  const { meta, call, run } = asrFixture();
  meta.terms = ["OpenAI", "量子计算"];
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
  expect(await db.prepare("SELECT * FROM leases").first()).toBeNull();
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
  expect(await db.prepare("SELECT * FROM leases").first()).toBeNull();
});
it("fails closed without a key", async () => {
  const { env, call, run } = asrFixture();
  delete env.ELEVENLABS_API_KEY;
  expect((await call()).result.isError).toBe(true);
  expect(run).not.toHaveBeenCalled();
});
