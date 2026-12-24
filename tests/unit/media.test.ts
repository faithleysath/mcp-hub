import { models } from "../../gateway/policy/ai";
import { toToolSchema } from "../../shared/mcp";
import { Bill } from "../../gateway/policy/credits";
import { HubLedger } from "../../gateway/policy/ledger";
import { settings, media } from "../../shared/policy";
import { DatabaseSync } from "node:sqlite";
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
vi.mock("node:fs", async (original) => ({
  ...(await original<typeof import("node:fs")>()),
  existsSync: () => true,
  readFileSync: vi.fn(),
  writeFileSync: vi.fn(),
  renameSync: vi.fn(),
}));

function storage() {
  const db = new DatabaseSync(":memory:");
  return {
    sql: {
      exec(query: string, ...args: string[]) {
        const rows = db.prepare(query).all(...args);
        return { toArray: () => rows };
      },
    },
    transactionSync: (fn: () => unknown) => fn(),
  } as unknown as DurableObjectStorage;
}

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
function asrFixture() {
  const meta = {
    start: 63,
    end: 105,

    video: "BV1xx411c7mD",
    cid: "9",
    language: "zh",
    part: 1,
  };
  expect(blocks({ ...meta, start: 64 })).toEqual([60]);
  expect(blocks({ ...meta, end: 121 })).toEqual([60, 120]);
  const db = storage(),
    run = vi.fn(async () => ({
      text: "你好",
      transcription_info: { duration: 12.5, duration_after_vad: 4 },
      segments: [{ start: 6, end: 10, text: "你好" }],
    }));
  const env = {
    AI: { run },
    BILIBILI_ORIGIN_KEY: "test",
  } as unknown as Env;
  const l = new HubLedger({ storage: db } as DurableObjectState);
  env.LEDGER = {
    idFromName: () => 1,
    get: () => ({
      fetch: (url: string, o: any) => l.fetch(new Request(url, o)),
    }),
  } as any;
  const bill = new Bill({} as D1Database, { ipHash: "ip" }, settings.parse({}));
  vi.spyOn(bill, "take").mockResolvedValue({ free_held: 110 } as any);
  const finish = vi.spyOn(bill, "finish").mockResolvedValue();
  let fail = false;
  vi.stubGlobal("fetch", async (url: string) =>
    url.endsWith("/audio")
      ? new Response(new Uint8Array([1]), {
          status: fail ? 502 : 200,
          headers: { "Content-Type": "audio/mpeg" },
        })
      : Response.json({ ...meta, source: "asr" }),
  );
  const call = async () =>
    (
      await mediaCall(
        env,
        1,
        "transcript",
        { video: meta.video, start: meta.start, duration: 42 },
        bill,
        new AbortController().signal,
      )
    ).json<any>();
  return {
    meta,
    db,
    run,
    finish,
    call,
    audioFailure: (failed: boolean) => (fail = failed),
  };
}
it("bills both transcribed blocks even when no segment overlaps the window", async () => {
  const { meta, call, finish, run } = asrFixture();
  meta.start = 20;
  meta.end = 62;
  expect((await call()).result.structuredContent).toMatchObject({
    source: "asr",
    segments: [],
    charged_minutes: 2,
    freshness: { cached: false },
  });
  expect(run).toHaveBeenCalledTimes(2);
  expect(finish).toHaveBeenLastCalledWith(expect.anything(), 52);
});
it.each([
  { text: "你好", duration: 60 },
  { text: "", duration: 0 },
])(
  "refunds inconsistent empty Whisper output %o",
  async ({ text, duration }) => {
    const { call, finish, run, db } = asrFixture();
    run.mockResolvedValueOnce({
      text,
      transcription_info: { duration, duration_after_vad: 0 },
      segments: [],
    });
    expect((await call()).result.isError).toBe(true);
    expect(finish).toHaveBeenLastCalledWith(expect.anything(), 0);
    expect(
      new Inference(db).lookup([models.asr + ":bili:v2:9:zh:1"], true),
    ).toEqual([]);
  },
);
it("stores a silent minute and charges only a cache hit on repeat", async () => {
  const { call, finish, run, db } = asrFixture();
  run.mockResolvedValueOnce({
    text: "",
    transcription_info: { duration: 60, duration_after_vad: 0 },
    segments: [],
  });
  expect((await call()).result.structuredContent).toMatchObject({
    segments: [],
    charged_minutes: 1,
    freshness: { cached: false },
  });
  expect(finish).toHaveBeenLastCalledWith(expect.anything(), 110);
  expect(
    new Inference(db).lookup([models.asr + ":bili:v2:9:zh:1"], true)[0].value,
  ).toEqual([]);
  expect((await call()).result.structuredContent).toMatchObject({
    segments: [],
    charged_minutes: 0,
    freshness: { cached: true },
  });
  expect(finish).toHaveBeenLastCalledWith(expect.anything(), 5);
  expect(run).toHaveBeenCalledOnce();
});
it("coordinates bounded audio, singleflight, refunds and absolute aligned cached segments", async () => {
  const { call, finish, run, db, audioFailure } = asrFixture();
  const expectRefund = async () => {
    expect((await call()).result.isError).toBe(true);
    expect(finish).toHaveBeenLastCalledWith(expect.anything(), 0);
    expect(
      new Inference(db).lookup([models.asr + ":bili:v2:9:zh:1"], true),
    ).toEqual([]);
  };
  audioFailure(true);
  await expectRefund();
  audioFailure(false);
  expect(new Inference(db).usage().freeDaily).toBe(0);
  run.mockRejectedValueOnce(Error("timeout"));
  await expectRefund();
  run.mockClear();
  const [a] = await Promise.all([call(), call()]);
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
  expect(
    new Inference(db).lookup([models.asr + ":bili:v2:9:zh:1"], true)[0]
      .expires - 86400000,
  ).toBe(Date.parse(hit.freshness.fetched_at));
  expect(run).toHaveBeenCalledTimes(1);
  expect(new Inference(db).usage().freeDaily).toBe(100);
  expect(finish).toHaveBeenCalledWith(expect.anything(), 31);
  expect(finish).toHaveBeenLastCalledWith(expect.anything(), 5);
});

it("uses the original expiry when a concurrent ASR result wins admission", async () => {
  const fetched = Date.now() - 60000;
  const slot = vi.fn(async (url: string) =>
    Response.json(
      url.endsWith("/lookup")
        ? []
        : {
            hit: {
              expires: fetched + 86400000,
              value: [{ start: 1, end: 2, text: "ok" }],
            },
          },
    ),
  );
  const env = {
    LEDGER: { idFromName: () => 1, get: () => ({ fetch: slot }) },
  } as unknown as Env;
  const bill = new Bill({} as D1Database, { ipHash: "ip" }, settings.parse({}));
  vi.spyOn(bill, "take").mockResolvedValue({ free_held: 110 } as any);
  const finish = vi.spyOn(bill, "finish").mockResolvedValue();
  const origin = vi.fn(async () =>
    Response.json({
      source: "asr",
      cid: "123",
      video: "av1",
      language: "zh",
      start: 0,
      end: 60,
      part: 1,
    }),
  );
  vi.stubGlobal("fetch", origin);
  const msg = await (
    await mediaCall(
      env,
      1,
      "transcript",
      { video: "av1" },
      bill,
      AbortSignal.timeout(1000),
    )
  ).json<any>();
  expect(msg.result.structuredContent.freshness).toMatchObject({
    cached: true,
    fetched_at: new Date(fetched).toISOString(),
    ttl_sec: 86400,
  });
  expect(origin).toHaveBeenCalledOnce();
  expect(finish).toHaveBeenLastCalledWith(expect.anything(), 5);
});
import { Inference } from "../../gateway/policy/inference";
it("enforces independent UTC day caps, keeps one ASR lease and never refunds sent calls", () => {
  const ai = new Inference(storage()),
    config = settings.parse({ freeDaily: 60, paidDaily: 1 });
  const start = (key: string, n: number, paid = false) =>
    ai.start({ key, n, asr: true, paid, config });
  const first = start("a", 60);
  expect(first.token).toBeTruthy();
  expect(start("a", 1)).toEqual({ busy: true });
  expect(start("b", 1, true)).toEqual({ busy: true });
  expect(ai.finish({ token: first.token!, sent: true })).toBe(true);
  expect(ai.finish({ token: first.token!, sent: false })).toBe(false);
  expect(start("b", 1)).toEqual({ denied: true });
  const paid = start("c", 1, true);
  expect(paid.pool).toBe("paidDaily");
  ai.finish({ token: paid.token!, sent: true });
  expect(start("d", 1, true)).toEqual({ denied: true });
  expect(ai.usage()).toEqual({ freeDaily: 60, paidDaily: 1 });
  expect(ai.usage(Date.now() + 86400000)).toEqual({
    freeDaily: 0,
    paidDaily: 0,
  });
});
