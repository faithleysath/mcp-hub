import { toToolSchema } from "../../shared/mcp";
import {
  defaults,
  NETEASE_LOCAL_TOOLS,
  originPrice,
  settings,
} from "../../shared/policy";
import { Bill } from "../../gateway/policy/credits";
import { creditDB } from "./credit-fixture";
import { it, expect, vi, afterEach } from "vitest";
import Ajv from "ajv/dist/2020";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import gateway, { type Env } from "../../gateway/router";
import { fit, invoke } from "../../servers/netease-music";
import { tools } from "../../servers/netease-music/tools";
const schemas = tools.map(toToolSchema);
import { catalog, endpoint } from "../../catalog";

const artist = { id: 8, name: "歌手" };
const album = { id: 9, name: "专辑", artists: [artist] };
const song = (id: number) => ({
  id,
  name: "歌曲" + id,
  artists: [artist],
  album,
  duration: 123,
  privileges: [1],
  mp3Url: "private",
});
const playlist = {
  id: 10,
  name: "榜单",
  trackCount: 5,
  trackIds: [1, 2, 3, 4, 5].map((id) => ({ id })),
  tracks: [{ id: 1, name: "第一", ar: [artist], al: album, dt: 123 }],
};
const ajv = new Ajv({ strict: false });
const mock = (...data: object[]) => {
  const fn = vi.fn();
  for (const x of data)
    fn.mockResolvedValueOnce(
      x instanceof Response ? x : Response.json({ code: 200, ...x }),
    );
  vi.stubGlobal("fetch", fn);
  return fn;
};
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
async function call(key: string, args: object = {}) {
  const name = key;
  const result = await invoke(name, args);
  expect(result).not.toHaveProperty("isError");
  if (!("structuredContent" in result)) throw Error(result.content[0].text);
  const data = result.structuredContent;
  expect(result.content[0].text).toBe(JSON.stringify(data));
  expect(JSON.stringify(result)).not.toMatch(/privileges|mp3Url|private/);
  expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(
    48 * 1024,
  );
  const validate = ajv.compile(
    schemas.find((t) => t.name === name)!.outputSchema,
  );
  expect(validate(data), JSON.stringify(validate.errors)).toBe(true);
  return data;
}

it("clips individual comments without skipping records on cursor pages", () => {
  const next_cursor = "1234567890".repeat(4);
  const comments = Array.from({ length: 20 }, (_, i) => ({
    id: String(i),
    content: "评".repeat(1000),
  }));
  const data = fit({ items: comments, next_cursor }, 0);
  expect(data).toMatchObject({ truncated: true, next_cursor });
  expect(data.items).toHaveLength(20);
  for (const [i, comment] of data.items.entries()) {
    expect(comment.id).toBe(String(i));
    expect(comment.content).toMatch(/^评{1,999}…$/);
  }
});
it("bounds comment pages and handles missing covers and playlist counts", async () => {
  const data = fit(
    {
      items: Array.from({ length: 100 }, () => ({
        content: "评".repeat(200),
      })),
      next_offset: 110,
    },
    10,
  );
  expect(data.truncated).toBe(true);
  expect(data.next_offset).toBe(10 + data.items.length);
  expect(data.items.length).toBeLessThan(100);
  mock({ songs: [] }, { songs: [null] });
  for (const id of ["1", "2"]) {
    const error = await invoke("get_covers", { type: "song", id });
    expect(error.content[0].text).toContain("No official cover found");
  }
  const schema = schemas.find((t) => t.name === "get_playlist")!.outputSchema;
  expect(ajv.validate(schema.properties!.track_count, null)).toBe(true);
});
it("searches each type and follows only fixed public GET routes", async () => {
  const fetch = mock(
    { result: { songs: [song(1)], hasMore: true } },
    { result: { artists: [artist], artistCount: 1 } },
    { result: { playlists: [playlist], playlistCount: 1 } },
    { list: [playlist, playlist] },
  );
  const query = "a&cookie=bad";
  expect(await call("search", { query })).toMatchObject({
    items: [{ id: "1", duration_ms: 123 }],
    next_offset: 1,
  });
  expect((await call("search", { query, type: "artist" })).items).toEqual([
    { ...artist, id: "8" },
  ]);
  expect(
    (await call("search", { query, type: "playlist" })).items[0],
  ).toMatchObject({ track_count: 5 });
  expect(await call("get_charts", { offset: 1 })).toMatchObject({
    next_offset: null,
    items: [{ id: "10" }],
  });
  for (const [url, init] of fetch.mock.calls) {
    expect(new URL(url).origin).toBe("https://music.163.com");
    expect(init).toMatchObject({
      method: "GET",
      redirect: "manual",
      credentials: "omit",
    });
    expect(init.headers).toBeUndefined();
  }
  expect(new URL(fetch.mock.calls[0][0]).searchParams.get("s")).toBe(query);
});

it("reuses embedded tracks, batches only missing IDs and advances past missing songs", async () => {
  const f = mock(
    { playlist },
    { playlist },
    { songs: [song(3), song(2)] },
    { playlist },
    { songs: [song(5)] },
  );
  const base = { playlist_id: "10" };
  expect(await call("get_playlist", { ...base, limit: 1 })).toMatchObject({
    items: [{ id: "1", duration_ms: 123 }],
    partial: false,
    next_offset: 1,
  });
  expect(f).toHaveBeenCalledTimes(1);
  expect(await call("get_playlist", { ...base, limit: 3 })).toMatchObject({
    items: [{ id: "1" }, { id: "2" }, { id: "3" }],
    track_count: 5,
    missing_ids: [],
    partial: false,
    next_offset: 3,
  });
  expect(new URL(f.mock.calls[2][0]).searchParams.get("c")).toBe(
    '[{"id":2},{"id":3}]',
  );
  expect(await call("get_playlist", { ...base, offset: 3 })).toMatchObject({
    items: [{ id: "5" }],
    track_count: 5,
    missing_ids: ["4"],
    partial: true,
    next_offset: null,
  });
  expect(f).toHaveBeenCalledTimes(5);
});

it("preserves duplicate and large song IDs, artist, album and both similar kinds", async () => {
  mock(
    new Response(
      '{"code":200,"songs":[{"id":99999999999999999999,"name":"大"},{"id":2,"name":"二"}]}',
    ),
    { artist, hotSongs: [song(1), song(2)] },
    { album: { ...album, songs: [song(1), song(2)] } },
    { songs: [song(3)] },
    { playlists: [playlist] },
  );
  const big = "9".repeat(20);
  expect(
    await call("get_songs", { song_ids: ["2", big, "2", "4"] }),
  ).toMatchObject({
    items: [{ id: "2" }, { id: big }, { id: "2" }],
    missing_ids: ["4"],
  });
  expect(await call("get_artist", { artist_id: "8", limit: 1 })).toMatchObject({
    id: "8",
    items: [{ id: "1" }],
  });
  expect(await call("get_album", { album_id: "9", offset: 1 })).toMatchObject({
    id: "9",
    items: [{ id: "2" }],
    next_offset: null,
  });
  expect(
    await call("find_similar", { song_id: "1", kind: "songs" }),
  ).toMatchObject({
    items: [{ id: "3" }],
  });
  expect(
    await call("find_similar", { song_id: "1", kind: "playlists" }),
  ).toMatchObject({ items: [{ id: "10" }] });
});

it("uses v1 album tracks even when album.songs is empty", async () => {
  const f = mock({
    album: { ...album, id: 18905, songs: [] },
    songs: [{ id: 186016, name: "歌曲", ar: [artist], al: album, dt: 123 }],
  });
  expect(await call("get_album", { album_id: "18905" })).toMatchObject({
    id: "18905",
    track_count: 1,
    items: [{ id: "186016", duration_ms: 123 }],
    next_offset: null,
  });
  expect(f.mock.calls[0][0]).toBe("https://music.163.com/api/v1/album/18905");
});

it.each([
  ["22707008", { pureMusic: true }],
  ["139774", { pureMusic: true }],
  ["1", { nolyric: true }],
  ["2", { uncollected: true }],
  ["3", {}],
] as const)(
  "suppresses non-lyric text and translations for %s",
  async (song_id, flags) => {
    mock({
      ...flags,
      lrc: {
        lyric:
          song_id === "3"
            ? ""
            : "[00:00]作曲：甲\n[00:01]编曲：乙\n[00:02]制作人：丙\n[00:03]纯音乐，请欣赏",
      },
      tlyric: { lyric: "[00:03]Instrumental" },
    });
    expect(await call("get_lyrics", { song_id, limit: 1 })).toMatchObject({
      status:
        song_id === "2"
          ? "uncollected"
          : ["1", "3"].includes(song_id)
            ? "no_lyric"
            : "pure_music",
      has_lyrics: false,
      has_translation: false,
      total_lines: 0,
      items: [],
      translation_lines: [],
      next_offset: null,
    });
  },
);

it("pages original and translation independently without guessing why lyrics are unavailable", async () => {
  const lrc = { lyric: "[00:01]A\r\n[00:02]B\n" },
    tlyric = { lyric: "甲\n乙" };
  mock({ lrc, tlyric }, { lrc, tlyric }, { lrc }, { lrc: { lyric: "" } });
  const args = { song_id: "1" };
  expect(await call("get_lyrics", { ...args, limit: 1 })).toMatchObject({
    status: "ok",
    has_lyrics: true,
    has_translation: true,
    total_lines: 2,
    items: ["[00:01]A"],
    translation_lines: ["甲"],
    next_offset: 1,
    url: "https://music.163.com/song?id=1",
  });
  expect(
    await call("get_lyrics", {
      ...args,
      offset: 1,
      include_translation: false,
    }),
  ).toMatchObject({
    items: ["[00:02]B"],
    translation_lines: [],
    next_offset: null,
  });
  expect(await call("get_lyrics", args)).toMatchObject({
    has_translation: false,
    status: "ok",
  });
  expect(await call("get_lyrics", args)).toMatchObject({
    status: "no_lyric",
    has_lyrics: false,
    total_lines: 0,
    items: [],
    next_offset: null,
  });
});

it("shortens oversized pages without losing the next LRC line", async () => {
  const lyric = Array.from(
    { length: 100 },
    (_, i) => i + "中".repeat(500),
  ).join("\n");
  mock({ lrc: { lyric } });
  const page = await call("get_lyrics", { song_id: "1", limit: 100 });
  expect(page.items.length).toBeGreaterThan(0);
  expect(page.next_offset).toBe(page.items.length);
  expect(page.next_offset).toBeLessThan(100);
});

it("projects public comment fields and follows opaque cursors for threads and replies", async () => {
  const row = {
    commentId: 1,
    content: "评".repeat(999),
    likedCount: 9,
    time: 123,
    user: { nickname: "公开", userId: 123456, avatarUrl: "private" },
    ipLocation: { location: "private" },
  };
  const f = mock(
    { data: { comments: [row], cursor: "normalHot#1", hasMore: true } },
    { data: { comments: [row], time: 42, hasMore: true } },
  );
  const first = await call("get_comments", { resource_id: "1" });
  expect(first.items).toEqual([
    {
      comment_id: "1",
      content: "评".repeat(300),
      likes: 9,
      time: 123,
      nickname: "公开",
    },
  ]);
  expect(JSON.parse(decodeURIComponent(atob(first.next_cursor)))).toEqual({
    cursor: "normalHot#1",
    page: 2,
  });
  expect(first).not.toHaveProperty("next_page");
  expect(
    await call("get_comment_replies", {
      type: "podcast",
      resource_id: "9",
      comment_id: "1",
    }),
  ).toMatchObject({ next_cursor: expect.any(String) });
  expect(f.mock.calls[1][0]).toBe(
    "https://interface.music.163.com/eapi/resource/comment/floor/get",
  );
});
it("rejects invalid IDs, extra fields and invalid limits before fetch", async () => {
  const f = mock();
  for (const args of [
    { resource_id: "1", page: 2 },
    { resource_id: "1", song_id: "1" },
    { resource_id: "1", cursor: "bad" },
    { resource_id: "1", limit: 11 },
    { song_id: "1", limit: 11 },
    { song_id: 1 },
    { song_id: "../2" },
    { song_id: "1&x=1" },
    { song_id: "1".repeat(21) },
    { song_id: "1", cookie: "bad" },
    { song_id: "1", offset: -1 },
  ]) {
    const result = await invoke("get_comments", args);
    expect(result).toMatchObject({ isError: true });
    expect(result).not.toHaveProperty("structuredContent");
  }
  expect(
    await invoke("get_songs", { song_ids: Array(51).fill("1") }),
  ).toMatchObject({ isError: true });
  expect(f).not.toHaveBeenCalled();
});

it.each([403, 429, 503, -460, -462, 4000001])(
  "does not retry or cache upstream failure %i",
  async (code) => {
    const f = mock(
      code === 4000001
        ? new Response(new Uint8Array(4194305))
        : code < 0
          ? { code }
          : new Response(null, { status: code }),
    );
    const cache = { match: vi.fn(async () => undefined), put: vi.fn() };
    const r = await invoke("get_charts", {}, cache);
    expect(r).toMatchObject({ isError: true });
    expect(r.content[0].text).toContain(
      code === 4000001 ? "4 MiB" : String(code),
    );
    expect(f).toHaveBeenCalledTimes(1);
    expect(cache.put).not.toHaveBeenCalled();
  },
);

it("aborts after 6 seconds and bounds a two-request playlist to 10 seconds", async () => {
  vi.useFakeTimers();
  const hang = (_: string, { signal }: RequestInit) =>
    new Promise((_, reject) =>
      signal!.addEventListener("abort", () => reject(signal!.reason)),
    );
  const f = vi.fn(hang);
  vi.stubGlobal("fetch", f);
  const first = invoke("get_charts", {});
  await vi.advanceTimersByTimeAsync(6000);
  expect(await first).toMatchObject({ isError: true });
  expect(f).toHaveBeenCalledTimes(1);
  f.mockImplementationOnce(
    () =>
      new Promise((resolve) =>
        setTimeout(() => resolve(Response.json({ playlist, code: 200 })), 5000),
      ),
  );
  const second = invoke("get_playlist", { playlist_id: "10" });
  await vi.advanceTimersByTimeAsync(10000);
  expect((await second).content[0].text).toContain("10 seconds");
  expect(f).toHaveBeenCalledTimes(3);
});

it("does not advertise a next page without a cursor", async () => {
  mock(
    { playlists: [playlist], more: true },
    { data: { comments: [], hasMore: true } },
  );
  expect(
    await call("discover_playlists", { action: "highquality" }),
  ).toMatchObject({ next_cursor: null });
  expect(await call("get_comments", { resource_id: "1" })).toMatchObject({
    next_cursor: null,
  });
});
it("projects vis quality metadata without media URLs", async () => {
  mock(
    { songs: [song(1)] },
    { data: { vis: { br: 128000, sr: 44100, url: "private" } } },
  );
  const result = await call("get_songs", {
    song_ids: ["1"],
    include_quality: true,
  });
  expect(result.items[0].quality.vis).toEqual({ br: 128000, sr: 44100 });
});
it.each([
  ["get_search_discovery", { action: "suggest" }, "query"],
  ["find_similar", { kind: "artists" }, "artist_id"],
  ["get_comments", { type: "album" }, "resource_id"],
  ["call_read_api", { api_id: "keyword_matches" }, "query"],
  ["call_read_api", { api_id: "playlist_stats" }, "id"],
  ["call_read_api", { api_id: "playlist_stats", query: "test" }, "id"],
] as const)("names missing fields for %s %j", async (name, args, field) => {
  const result = await invoke(name, args);
  expect(JSON.parse(result.content[0].text)).toMatchObject({
    code: "INVALID_ARGUMENTS",
    message:
      name === "get_comments"
        ? expect.stringContaining("Invalid arguments")
        : "Missing required parameter: " + field,
  });
});
const limit = { limit: async () => ({ success: true }) };
const env = {
  EDGE_IP_GUARD: limit,
  DB: creditDB(),
  IP_SALT: "test",
  EVENTS: { writeDataPoint: vi.fn() },
} as unknown as Env;
const ctx = { waitUntil: (p: Promise<unknown>) => void p } as ExecutionContext;
const entry = catalog.find((e) => e.slug === "netease-music")!;
const url = endpoint(entry);
it.each(["cache", "take"])(
  "leaves zero credits after tool timeout during %s",
  async (stage) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const db = creditDB();
    let started!: () => void, release!: () => void;
    const ready = new Promise<void>((resolve) => {
        started = resolve;
      }),
      gate = new Promise<void>((resolve) => {
        release = resolve;
      });
    const block = async () => {
      started();
      await gate;
    };
    const take = Bill.prototype.take;
    const spy = vi
      .spyOn(Bill.prototype, "take")
      .mockImplementation(async function (this: Bill, ...args) {
        const hold = await take.apply(this, args);
        if (stage === "take") await block();
        return hold;
      });
    vi.stubGlobal("caches", {
      default: {
        match: async () => {
          if (stage === "cache") await block();
        },
      },
    });
    const used = async () =>
      (
        await db
          .prepare("SELECT coalesce(sum(used),0) n FROM ip_windows")
          .all<{ n: number }>()
      ).results[0].n;
    try {
      const pending = gateway.fetch(
        new Request(url, {
          method: "POST",
          headers: { "MCP-Protocol-Version": "2025-11-25" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: "get_charts", arguments: {} },
          }),
        }),
        { ...env, DB: db },
        ctx,
      );
      await ready;
      expect(await used()).toBe(stage === "take" ? 5 : 0);
      await vi.advanceTimersByTimeAsync(10001);
      release();
      const response = await pending;
      expect(
        JSON.parse((await response.json<any>()).result.content[0].text).code,
      ).toBe("TIMEOUT");
      await vi.advanceTimersByTimeAsync(0);
      expect(spy).toHaveBeenCalledTimes(stage === "take" ? 1 : 0);
      expect(await used()).toBe(0);
    } finally {
      release();
      spy.mockRestore();
    }
  },
);
it("isolates RPC IDs in gateway cache and normalizes defaults", async () => {
  const records = new Map<string, Response>();
  const cache = {
    match: async (k: string) => records.get(k)?.clone(),
    put: async (k: string, v: Response) => {
      records.set(k, v);
    },
  };
  vi.stubGlobal("caches", { default: cache });
  const f = mock({ list: [playlist] }, { list: [] });
  for (const [id, args] of [
    ["rpc-A", {}],
    ["rpc-B", { limit: 10, offset: 0 }],
    ["rpc-C", { offset: 1 }],
  ]) {
    const res = await gateway.fetch(
      new Request(url, {
        headers: { "MCP-Protocol-Version": "2025-11-25" },
        method: "POST",
        body: JSON.stringify({
          jsonrpc: "2.0",
          id,
          method: "tools/call",
          params: { name: "get_charts", arguments: args },
        }),
      }),
      env,
      ctx,
    );
    expect(res.headers.get("X-MCP-Cache")).toBe(
      id === "rpc-B" ? "hit" : "miss",
    );
    expect(await res.json()).toMatchObject({
      id,
      result: {
        structuredContent: { items: id === "rpc-C" ? [] : [{ id: "10" }] },
      },
    });
  }
  expect(f).toHaveBeenCalledTimes(2);
  expect(records.size).toBe(1);
  for (const [key, v] of records) {
    expect(v.headers.get("Cache-Control")).toContain("max-age=3600");
    expect(key + (await v.text())).not.toMatch(
      /rpc-|jsonrpc|structuredContent/,
    );
  }
});

it("negotiates official SDK Streamable HTTP and calls through the gateway", async () => {
  mock({ list: [playlist] });
  const client = new Client({ name: "test", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), {
      fetch: async (input, init) =>
        gateway.fetch(new Request(String(input), init as any), env, ctx) as any,
    }),
  );
  try {
    const { tools } = await client.listTools();
    const music = tools.filter((t) => t.name !== "submit_feedback");
    expect(music).toHaveLength(25);
    for (const t of music) {
      expect(t.title).toMatch(/^[ -~]+$/);
      expect(t.annotations).toMatchObject({
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: t.name !== "list_read_apis",
      });
      expect(t.inputSchema.properties).toBeDefined();
      expect(t.outputSchema?.properties).toBeDefined();
    }
    expect(
      await client.callTool({ name: "get_charts", arguments: {} }),
    ).toMatchObject({ structuredContent: { items: [{ id: "10" }] } });
  } finally {
    await client.close();
  }
});

it("prices local netease tools at hit rate and charges 1 credit through the gateway", async () => {
  const cfg = settings.parse({});
  for (const name of NETEASE_LOCAL_TOOLS) {
    expect(originPrice(cfg, "netease-music", name.split(".")[1])).toBe(1);
  }
  expect(originPrice(cfg, "netease-music", "get_charts")).toBe(5);
  expect(
    originPrice(
      settings.parse({ prices: { ...defaults, hit: 2 } }),
      "netease-music",
      "resolve_link",
    ),
  ).toBe(2);
  expect(
    originPrice(
      settings.parse({ overrides: { "netease-music.resolve_link": 3 } }),
      "netease-music",
      "resolve_link",
    ),
  ).toBe(3);

  const db = creditDB();
  const res = await gateway.fetch(
    new Request(url, {
      method: "POST",
      headers: { "MCP-Protocol-Version": "2025-11-25" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "list_read_apis", arguments: {} },
      }),
    }),
    { ...env, DB: db },
    ctx,
  );
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({
    result: { structuredContent: { items: expect.any(Array) } },
  });
  const used = (
    await db
      .prepare("SELECT coalesce(sum(used),0) n FROM ip_windows")
      .all<{ n: number }>()
  ).results[0].n;
  expect(used).toBe(1);
});

it("rejects removed artist albums and podcast episodes actions and floors newsong limit", async () => {
  expect(
    await invoke("get_artist", { artist_id: "6452", action: "albums" }),
  ).toMatchObject({ isError: true });
  expect(
    await invoke("get_podcast", { podcast_id: "1", action: "episodes" }),
  ).toMatchObject({ isError: true });

  const f = mock({
    result: [song(1), song(2), song(3), song(4), song(5)],
  });
  const res = await call("get_recommended_public", { kind: "songs", limit: 2 });
  expect(new URL(f.mock.calls[0][0]).searchParams.get("limit")).toBe("10");
  expect(res.items).toHaveLength(2);
});
