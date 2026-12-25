import { toToolSchema } from "../../shared/mcp";
import { it, expect, vi } from "vitest";
import { Ajv2020 } from "ajv/dist/2020.js";
import { tools } from "../../servers/bilibili/tools";
const schemas = tools.map(toToolSchema);
import { adapters } from "../../gateway/adapters";
import { fixture } from "./db";
import { MediaVault } from "../../gateway/codemode/vault";
function mediaCall(
  env: Env,
  id: number,
  name: string,
  args: object,
  signal: AbortSignal,
) {
  return adapters.bilibili({
    env: { ...env, DB: fixture().DB, BILIBILI_ORIGIN_KEY: "test" },
    id,
    tool: "get_" + name,
    data: { params: { arguments: args } },
    signal,
  } as any);
}
import { strip } from "../../gateway/codemode";
import type { Env } from "../../gateway/env";
import { canvas } from "../../servers/bilibili/vision";
import { EventEmitter } from "node:events";
import { spawn } from "node:child_process";
import {
  Reader,
  audioTracks,
  dash,
  Busy,
  ffmpeg,
} from "../../servers/bilibili/stream";
import {
  schemas as internal,
  subtitles,
  mediaServer,
} from "../../servers/bilibili/media";
vi.mock("../../servers/bilibili/jpeg", () => ({
  init: async () => {},
  unpack: async () => canvas(32, 16),
  pack: async () => Buffer.from("ffd8ffc0001108001000100301", "hex"),
}));
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  spawn: vi.fn(),
}));
it("handles FFmpeg startup failure without pipes or a close event", async () => {
  const child = new EventEmitter();
  vi.mocked(spawn).mockReturnValueOnce(child as ReturnType<typeof spawn>);
  const result = ffmpeg(new Reader(Date.now() + 1000), [], 1024);
  child.emit("error", Object.assign(new Error("EMFILE"), { code: "EMFILE" }));
  await expect(result).rejects.toThrow(Busy);
});

it("serves health during FFmpeg, queues only two jobs and reaps children before advancing", async ({
  onTestFinished,
}) => {
  const native =
    await vi.importActual<typeof import("node:child_process")>(
      "node:child_process",
    );
  const children: import("node:child_process").ChildProcess[] = [];
  let running = 0,
    peak = 0;
  vi.mocked(spawn).mockImplementation(((binary: string) => {
    expect(binary).toBe("/usr/bin/ffmpeg");
    const child = native.spawn(process.execPath, [
      "-e",
      children.length === 0
        ? "setInterval(()=>{},1000)"
        : "process.stderr.write('pts_time: 0');process.stdout.write(Buffer.from('ffd8ffc0001108001000100301','hex'))",
    ]);
    children.push(child);
    peak = Math.max(peak, ++running);
    child.once("close", () => running--);
    return child;
  }) as typeof spawn);
  vi.spyOn(Reader.prototype, "api").mockImplementation(async (path) =>
    path === "player/pagelist"
      ? [{ duration: 60, cid: 42 }]
      : {
          dash: {
            video: [
              {
                id: 16,
                baseUrl: "mock",
                SegmentBase: { Initialization: "0-7", indexRange: "8-51" },
              },
            ],
          },
        },
  );
  const head = Buffer.alloc(52);
  head.write("sidx", 12);
  head.writeUInt32BE(1000, 24);
  head.writeUInt16BE(1, 38);
  head.writeUInt32BE(500, 40);
  head.writeUInt32BE(5000, 44);
  vi.spyOn(Reader.prototype, "read").mockResolvedValue(head);
  const app = mediaServer().listen(0, "127.0.0.1");
  onTestFinished(() => {
    for (const child of children) child.kill("SIGKILL");
    app.closeAllConnections();
    app.close();
    vi.restoreAllMocks();
    vi.mocked(spawn).mockReset();
  });
  await new Promise<void>((ok) => app.once("listening", ok));
  const url = "http://127.0.0.1:" + (app.address() as any).port + "/internal/";
  const request = (n: number, signal?: AbortSignal) =>
    fetch(url + "media", {
      method: "POST",
      signal,
      body: JSON.stringify({
        tool: "frames",
        args: { video: "av" + (700 + n), timestamps: [0] },
      }),
    });
  const stop = new AbortController();
  const first = request(1, stop.signal).catch(() => null);
  await vi.waitFor(() => expect(children).toHaveLength(1));
  const pending = [request(2), request(3), request(4)];
  expect(
    await (
      await fetch(url + "health", { signal: AbortSignal.timeout(1000) })
    ).json(),
  ).toEqual({ ok: true });
  expect((await Promise.race(pending)).status).toBe(429);
  expect(children).toHaveLength(1);
  stop.abort();
  await first;
  expect((await Promise.all(pending)).map((r) => r.status).sort()).toEqual([
    200, 200, 429,
  ]);
  expect(children[0].signalCode).toBe("SIGKILL");
  expect(peak).toBe(1);
  expect(running).toBe(0);
  children.length = 0;
  await expect(
    ffmpeg(new Reader(Date.now() + 100), [], 1024),
  ).rejects.toThrow();
  expect(children[0].signalCode).toBe("SIGKILL");
  expect(running).toBe(0);
});

it("enforces part and start boundaries before dispatch", async () => {
  for (const [name, top] of [
    ["overview", 7199],
    ["subtitles", 3599],
  ] as const) {
    expect(internal[name].safeParse({ video: "av1", start: top }).success).toBe(
      true,
    );
    expect(
      internal[name].safeParse({ video: "av1", start: top + 1 }).success,
    ).toBe(false);
  }
  expect(
    internal.frames.safeParse({ video: "av1", timestamps: [3600] }).success,
  ).toBe(false);
  expect(
    internal.audio_clip.safeParse({ video: "av1", part: 1, start_sec: 3600 })
      .success,
  ).toBe(false);
  const response = await mediaCall(
    {} as Env,
    1,
    "overview",
    { video: "av1?p=2", part: 1 },
    AbortSignal.timeout(500),
  );
  expect(
    JSON.parse((await response.json<any>()).result.content[0].text).code,
  ).toBe("INVALID_ARGUMENTS");
});
it("prefers 128k, falls back once on bad index but not on throttling", async () => {
  const track = (bandwidth: number) => ({
    bandwidth,
    baseUrl: String(bandwidth),
    SegmentBase: { Initialization: "0-7", indexRange: "8-51" },
  });
  const audio = [64000, 192000, 128000, 96000].map(track);
  expect(audioTracks(audio).map((t) => t.bandwidth)).toEqual([128000, 96000]);
  expect(audioTracks([track(144000), track(112000)])[0].bandwidth).toBe(112000);
  const r = new Reader(Date.now() + 10000);
  vi.spyOn(r, "api").mockResolvedValue({ dash: { audio } });
  const read = vi.spyOn(r, "read").mockResolvedValue(Buffer.alloc(52));
  const call = () =>
    dash(r, { bvid: "av1", cid: "1", part: 1, duration: 60 }, [0]);
  await expect(call()).rejects.toThrow();
  expect(read.mock.calls.map((c) => c[0])).toEqual(["128000", "96000"]);
  read.mockClear().mockRejectedValue(new Busy());
  await expect(call()).rejects.toThrow(Busy);
  expect(read).toHaveBeenCalledOnce();
});
it.each(["zh", "en", "ja", "ko"])(
  "prefers matching %s subtitles over paid speech",
  async (language) => {
    const args = internal.subtitles.parse({ video: "av1", language });
    const r = new Reader(Date.now() + 10000);
    vi.spyOn(r, "api").mockResolvedValue({
      subtitle: { subtitles: [{ lan: language, subtitle_url: "human" }] },
    });
    vi.spyOn(r, "read").mockResolvedValue(
      Buffer.from(
        JSON.stringify({ body: [{ from: 0, to: 1, content: "ok" }] }),
      ),
    );
    expect(
      await subtitles(
        r,
        { bvid: "av1", cid: "87", part: 1, duration: 60 },
        args,
      ),
    ).toMatchObject({ source: "subtitle", language });
  },
);
it("prefers human tracks, distinguishes silent windows and skips empty bodies", async () => {
  const p = { bvid: "av1", cid: "42", part: 1, duration: 60 };
  const a = { source: "auto", start: 0, duration: 10, language: "zh" };
  const tracks = [
    { lan: "ai-zh", subtitle_url: "ai" },
    { lan: "zh-CN", subtitle_url: "human" },
  ];
  const r = new Reader(Date.now() + 10000);
  vi.spyOn(r, "api").mockResolvedValue({ subtitle: { subtitles: tracks } });
  const read = vi
    .spyOn(r, "read")
    .mockResolvedValue(
      Buffer.from(
        JSON.stringify({ body: [{ from: 1, to: 4, content: "text" }] }),
      ),
    );
  expect(await subtitles(r, p, a)).toMatchObject({
    source: "subtitle",
    subtitle_kind: "human",
    cached: false,
  });
  expect(read.mock.calls[0][0]).toBe("human");
  expect(await subtitles(r, p, a)).toMatchObject({ cached: true });
  expect(await subtitles(r, p, { ...a, start: 20 })).toMatchObject({
    source: "subtitle",
    start: 20,
    end: 30,
    segments: [],
  });
  expect(read).toHaveBeenCalledOnce();
  read.mockResolvedValue(Buffer.from('{"body":[]}'));
  expect(await subtitles(r, { ...p, cid: "44" }, a)).toEqual({
    code: "NOT_FOUND",
  });
  expect(read).toHaveBeenCalledTimes(3);
  vi.restoreAllMocks();
});
it("returns silent windows as subtitles without inference and forwards freshness", async () => {
  const fetcher = vi.fn(async () =>
    Response.json({
      source: "subtitle",
      language: "zh",
      subtitle_kind: "human",
      cached: true,
      fetched_at: new Date(Date.now() - 50000).toISOString(),
      start: 1,
      end: 15,
      segments: [],
    }),
  );
  vi.stubGlobal("fetch", fetcher);
  try {
    const call = async () =>
      (
        await mediaCall(
          {} as Env,
          1,
          "subtitles",
          { video: "av1", start: 1, duration: 14 },
          AbortSignal.timeout(1000),
        )
      ).json<any>();
    expect((await call()).result.structuredContent).toMatchObject({
      source: "subtitle",
      subtitle_kind: "human",
      segments: [],
      freshness: { cached: true, age_sec: 50, ttl_sec: 1800 },
    });
    expect(fetcher).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
  }
});
it("fails subtitles on a metadata 502 without starting ASR", async () => {
  const api = vi
    .spyOn(Reader.prototype, "api")
    .mockImplementation(async (path) => {
      if (path === "player/pagelist") return [{ cid: 777, duration: 30 }];
      throw new Error("metadata unavailable");
    });
  const app = mediaServer().listen(0, "127.0.0.1");
  try {
    await new Promise<void>((ok) => app.once("listening", ok));
    const local = fetch,
      port = (app.address() as any).port;
    const fetcher = vi.fn((url: string, init: RequestInit) =>
      local("http://127.0.0.1:" + port + new URL(url).pathname, init),
    );
    vi.stubGlobal("fetch", fetcher);
    const env = {} as Env;
    {
      const response = await mediaCall(
        env,
        1,
        "subtitles",
        { video: "av777" },
        AbortSignal.timeout(2000),
      );
      const msg = await response.json<any>();
      expect(JSON.parse(msg.result.content[0].text)).toMatchObject({
        code: "MAINTENANCE",
        retryable: true,
      });
    }
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(api.mock.calls.filter(([p]) => p === "player/wbi/v2")).toHaveLength(
      1,
    );
  } finally {
    app.close();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
});
it("returns real atlas time and marks degraded frames after Range failure", async () => {
  vi.spyOn(Reader.prototype, "api").mockImplementation(async (path) => {
    if (path === "player/pagelist")
      return [
        { duration: 90, cid: 1 },
        { duration: 90, cid: 2, part: "Scribe API" },
      ];
    if (path === "player/videoshot")
      return {
        index: [0, 0, 5, 15],
        img_x_len: 2,
        img_y_len: 1,
        img_x_size: 16,
        img_y_size: 16,
        image: ["test"],
      };
    throw Error("range unavailable");
  });
  vi.spyOn(Reader.prototype, "read").mockResolvedValue(Buffer.alloc(10));
  const app = mediaServer().listen(0, "127.0.0.1");
  try {
    await new Promise<void>((ok) => app.once("listening", ok));
    const port = (app.address() as any).port;
    const localFetch = fetch;
    vi.stubGlobal("fetch", (_: string, init: RequestInit) =>
      localFetch("http://127.0.0.1:" + port + "/internal/media", init),
    );
    const env = {} as unknown as Env;
    let first: string | undefined;
    for (const tool of ["frames", "overview", "overview"] as const) {
      const args =
        tool === "frames"
          ? { video: "av123?p=2", timestamps: [6] }
          : { video: "av123" };
      const { result: data } = await (
        await mediaCall(env, 1, tool, args, new AbortController().signal)
      ).json<any>();
      expect(data.structuredContent).toEqual(JSON.parse(data.content[0].text));
      const schema = schemas.find(
        (s) => s.name === "get_" + tool,
      )!.outputSchema;
      const validate = new Ajv2020({ strict: false }).compile(schema);
      expect(
        validate(data.structuredContent),
        JSON.stringify(validate.errors),
      ).toBe(true);
      if (tool === "frames") {
        expect(data.structuredContent.part).toBe(2);
        expect(data.structuredContent.freshness).toMatchObject({
          cached: false,
          ttl_sec: 0,
        });
        expect(data.structuredContent.source).toBe("videoshot_fallback");
        expect(data.structuredContent.frames[0].actual).toBe(5);
      } else {
        expect(data.structuredContent).not.toHaveProperty("cached");
        const f = data.structuredContent.freshness;
        expect(f).toMatchObject({ ttl_sec: 21600, cached: !!first });
        if (first) expect(f.fetched_at).toBe(first);
        first = f.fetched_at;
      }
      const vault = new MediaVault();
      const value = JSON.parse(strip(data, vault));
      expect(value.images[0]).toMatchObject({
        kind: "image",
        mime_type: "image/jpeg",
      });
      expect(vault.export(value)).toEqual([data.content[1]]);
    }
  } finally {
    vi.unstubAllGlobals();
    app.close();
    vi.restoreAllMocks();
  }
});
