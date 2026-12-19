import { DatabaseSync } from "node:sqlite";
import { build } from "esbuild";
import { it, expect, vi, afterEach } from "vitest";
import { analyse, canvas, feature, timeline } from "../servers/bilibili/vision";
import { allowance, matches, sidx } from "../servers/bilibili/stream";
import { MediaLedger, blocks, mediaCall } from "../apps/gateway/media";
import { Budget } from "../apps/gateway/ledger";
import { media } from "../shared/policies";
import type { Env } from "../apps/gateway";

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
  expect(allowance(media.bytes - 1, 1)).toBe(2 ** 31);
  expect(() => allowance(media.bytes, 1)).toThrow();
  const b = Buffer.alloc(44);
  b.write("sidx", 4);
  b.writeUInt32BE(1000, 16);
  b.writeUInt16BE(1, 30);
  b.writeUInt32BE(500, 32);
  b.writeUInt32BE(5000, 36);
  expect(sidx(b, 0)).toEqual([{ time: 0, end: 5, offset: 44, length: 500 }]);
});
it("ring-fences feedback and enforces all three minute caps", () => {
  const db = storage(),
    budget = new Budget(db),
    l = new MediaLedger(db, {} as Env);
  expect(media.asr.total * media.asr.perMinute).toBe(6000);
  for (let i = 0; i < 120; i++) {
    l.reserve("asr", String(i % 6), String(i % 4));
    if (i === 118) expect(() => l.reserve("asr", "0", "x")).toThrow();
  }
  expect(() => l.reserve("asr", "next", "next")).toThrow();
  expect(budget.remaining().ai).toBe(50);
  l.reserve("overview", "0");
  const other = new MediaLedger(storage(), {} as Env);
  for (let i = 0; i < 30; i++) other.reserve("asr", String(i), "same");
  expect(() => other.reserve("asr", "another", "same")).toThrow();
});
it("coordinates bounded audio, singleflight, refunds and absolute aligned cached segments", async () => {
  const meta = {
    start: 63,
    end: 105,
    videoKey: "9",
    video: "BV1xx411c7mD",
    cid: "9",
    language: "zh",
    page: 1,
  };
  expect(blocks({ ...meta, start: 64 })).toEqual([60]);
  expect(blocks({ ...meta, end: 121 })).toEqual([60, 120]);
  const db = storage(),
    run = vi.fn(async () => ({
      segments: [{ start: 6, end: 10, text: "你好" }],
    }));
  const env = { AI: { run }, BILIBILI_ORIGIN_KEY: "test" } as unknown as Env;
  const l = new MediaLedger(db, env);
  env.LEDGER = {
    idFromName: () => 1,
    get: () => ({ fetch: (_: string, o: any) => l.handle(JSON.parse(o.body)) }),
  } as any;
  let fail = true;
  vi.stubGlobal("fetch", async (url: string) =>
    url.endsWith("/audio")
      ? new Response(new Uint8Array([1]), {
          status: fail ? 502 : 200,
          headers: { "Content-Type": "audio/mpeg" },
        })
      : Response.json(meta),
  );
  const call = async () =>
    (await mediaCall(env, 1, "transcript", {}, "ip")).json<any>();
  expect((await call()).result.isError).toBe(true);
  fail = false;
  const [a] = await Promise.all([call(), call()]);
  expect(JSON.parse(a.result.content[0].text).segments[0].start).toBe(66);
  expect(JSON.parse((await call()).result.content[0].text).cached).toBe(true);
  expect(run).toHaveBeenCalledTimes(1);
  expect(
    db.sql.exec("SELECT n FROM media_usage WHERE k='asr'").toArray()[0].n,
  ).toBe(1);
});
