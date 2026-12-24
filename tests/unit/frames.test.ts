import { toToolSchema } from "../../shared/mcp";
import { it, expect, vi } from "vitest";
import { Ajv2020 } from "ajv/dist/2020.js";
import { tools } from "../../servers/bilibili/tools";
const schemas = tools.map(toToolSchema);
import { mediaCall } from "../../gateway/features/media";
import { Bill } from "../../gateway/policy/credits";
import { settings } from "../../shared/policy";
import { creditDB } from "./credit-fixture";
import { strip } from "../../gateway/codemode";
import type { Env } from "../../gateway/env";
import { canvas } from "../../servers/bilibili/vision";
import { Reader, audioTracks, dash, Busy } from "../../servers/bilibili/stream";
import {
  schemas as internal,
  transcript,
  mediaServer,
} from "../../servers/bilibili/media";
vi.mock("../../servers/bilibili/jpeg", () => ({
  init: async () => {},
  unpack: async () => canvas(32, 16),
  pack: async () => Buffer.from("ffd8ffc0001108001000100301", "hex"),
}));
it("enforces part and start boundaries before reserving credits", async () => {
  for (const [name, top] of [
    ["overview", 7199],
    ["transcript", 3599],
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
    internal.audio.safeParse({ video: "av1", part: 1, start: 3600 }).success,
  ).toBe(false);
  const bill = new Bill(creditDB(), { ipHash: "ip" }, settings.parse({}));
  const take = vi.spyOn(bill, "take");
  const response = await mediaCall(
    {} as Env,
    1,
    "overview",
    { video: "av1?p=2", part: 1 },
    bill,
    AbortSignal.timeout(500),
  );
  expect(
    JSON.parse((await response.json<any>()).result.content[0].text).code,
  ).toBe("INVALID_ARGUMENTS");
  expect(take).not.toHaveBeenCalled();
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
    const args = internal.transcript.parse({ video: "av1", language });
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
      await transcript(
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
  expect(await transcript(r, p, a)).toMatchObject({
    source: "subtitle",
    subtitle_kind: "human",
    cached: false,
  });
  expect(read.mock.calls[0][0]).toBe("human");
  expect(await transcript(r, p, a)).toMatchObject({ cached: true });
  expect(await transcript(r, p, { ...a, start: 20 })).toMatchObject({
    source: "subtitle",
    start: 20,
    end: 30,
    segments: [],
  });
  expect(read).toHaveBeenCalledOnce();
  read.mockResolvedValue(Buffer.from('{"body":[]}'));
  for (const source of ["auto", "subtitle"]) {
    expect(
      await transcript(r, { ...p, cid: "44" }, { ...a, source }),
    ).toMatchObject(
      source === "auto" ? { source: "asr" } : { code: "NOT_FOUND" },
    );
  }
  expect(read).toHaveBeenCalledTimes(5);
  vi.restoreAllMocks();
});
it("bills silent windows as subtitles without inference and forwards freshness", async () => {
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
    const bill = new Bill(creditDB(), { ipHash: "ip" }, settings.parse({}));
    const finish = vi.spyOn(bill, "finish");
    const call = async () =>
      (
        await mediaCall(
          {} as Env,
          1,
          "transcript",
          { video: "av1", start: 1, duration: 14 },
          bill,
          AbortSignal.timeout(1000),
        )
      ).json<any>();
    expect((await call()).result.structuredContent).toMatchObject({
      source: "subtitle",
      subtitle_kind: "human",
      segments: [],
      freshness: { cached: true, age_sec: 50, ttl_sec: 1800 },
    });
    expect(finish).toHaveBeenLastCalledWith(expect.anything(), 15);
    expect(fetcher).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
  }
});
it("refunds subtitle and auto on a metadata 502 without starting ASR", async () => {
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
    const ledger = vi.fn();
    const env = {
      LEDGER: { idFromName: () => 1, get: ledger },
    } as unknown as Env;
    const db = creditDB(0);
    await db
      .prepare(
        "INSERT INTO users (id,github_id,github_login,status,created_at,balance) VALUES ('test',1,'test','active',0,1000)",
      )
      .run();
    const bill = new Bill(
      db,
      { ipHash: "ip", userId: "test" },
      settings.parse({ ipLimit: 0 }),
    );
    for (const source of ["subtitle", "auto"]) {
      const response = await mediaCall(
        env,
        1,
        "transcript",
        { video: "av777", source },
        bill,
        AbortSignal.timeout(2000),
      );
      const msg = await response.json<any>();
      expect(JSON.parse(msg.result.content[0].text)).toMatchObject({
        code: "MAINTENANCE",
        retryable: true,
      });
      expect(
        (await db.prepare("SELECT balance FROM users").all()).results[0]
          .balance,
      ).toBe(1000);
    }
    expect(ledger).not.toHaveBeenCalled();
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(api.mock.calls.filter(([p]) => p === "player/wbi/v2")).toHaveLength(
      2,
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
    const env = {
      LEDGER: {
        idFromName: () => 1,
        get: () => ({ fetch: () => Response.json({ ok: true }) }),
      },
    } as unknown as Env;
    const metadata = await fetch("http://localhost/internal/media", {
      method: "POST",
      body: JSON.stringify({
        tool: "transcript",
        args: { video: "av123", part: 2, source: "asr" },
      }),
    });
    expect(await metadata.json()).toMatchObject({
      duration: 90,
      title: "Scribe API",
      language: "auto",
    });
    let first: string | undefined;
    for (const tool of ["frames", "overview", "overview"] as const) {
      const args =
        tool === "frames"
          ? { video: "av123?p=2", timestamps: [6] }
          : { video: "av123" };
      const { result: data } = await (
        await mediaCall(
          env,
          1,
          tool,
          args,
          new Bill(creditDB(), { ipHash: "ip" }, settings.parse({})),
          new AbortController().signal,
        )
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
      const images: any[] = [];
      expect(JSON.parse(strip(data, images))).toEqual({
        ...data.structuredContent,
        images: [{ kind: "image", index: 0, mimeType: "image/jpeg" }],
      });
      expect(images).toEqual([data.content[1]]);
    }
  } finally {
    vi.unstubAllGlobals();
    app.close();
    vi.restoreAllMocks();
  }
});
