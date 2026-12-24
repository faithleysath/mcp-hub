import { toToolSchema } from "../../shared/mcp";
import { creditDB } from "./credit-fixture";
import { it, expect, vi, afterEach } from "vitest";
import Ajv from "ajv/dist/2020";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import gateway, { type Env } from "../../gateway/router";
import { invoke, tools } from "../../servers/bilibili/tools";
import { resolve } from "../../servers/bilibili/resolve";
import { danmaku } from "../../servers/bilibili/tools/community";
import { Queue } from "../../servers/bilibili/upstream/queue";
import { Fault } from "../../servers/bilibili/upstream/failure";
import { Dependencies } from "../../servers/bilibili/upstream/cache";
import { cookie, sign } from "../../servers/bilibili/upstream/session";
import { pages } from "../../servers/bilibili/pagination";
import { fit, budget } from "../../servers/bilibili/result";
import { remote } from "../../gateway/adapters/bilibili";
const schemas = tools.map(toToolSchema);
import { invoke as metered } from "../../gateway/mcp/invoke";
import { Bill } from "../../gateway/policy/credits";
import { settings } from "../../shared/policy";
import { catalog } from "../../catalog";
import { decode, nonemptyPage } from "../../servers/bilibili/upstream/client";
import { ttl, inputs } from "../../servers/bilibili/contracts";
it("exposes exactly the 32 named typed contracts", () => {
  expect(schemas.map((t) => t.name).sort()).toEqual(Object.keys(ttl).sort());
  expect(schemas).toHaveLength(32);
  for (const s of schemas) {
    expect(s.inputSchema.additionalProperties).toBe(false);
    expect(s.outputSchema.additionalProperties).toBe(false);
    expect(JSON.stringify(s)).not.toContain('"count"');
    expect(s.outputSchema.properties).toHaveProperty("freshness");
  }
});
const v = {
  aid: 1,
  bvid: "BV1xx411c7mD",
  title: "Title",
  owner: { mid: 2, name: "A" },
  duration: 30,
  stat: { view: 1 },
  pic: "cover",
};
const season = {
  season_id: 1,
  media_id: 2,
  title: "Season",
  cover: "cover",
  stat: { views: 1 },
  episodes: [{ id: 1, title: "Episode" }],
};
const fixture: Record<
  Exclude<keyof typeof inputs, "search">,
  [object, ...any[]]
> = {
  get_search_suggestions: [{ query: "x" }, { tag: [{ value: "word" }] }],
  get_hot_search: [{}, { trending: { list: [{ keyword: "word" }] } }],
  get_popular: [{}, { list: [v], no_more: true }],
  get_ranking: [{}, { list: [v] }],
  list_weekly_issues: [{}, { list: [{ number: 12, subject: "Issue" }] }],
  get_weekly_videos: [{}, { list: [{ number: 12 }] }, { list: [v] }],
  get_essentials: [{}, { title: "Classic", list: [v] }],
  get_user: [
    { uid: "1" },
    {
      card: {
        mid: 1,
        name: "A",
        face: "pic",
        level_info: { current_level: 2 },
      },
      archive_count: 5,
      article_count: 1,
    },
    { following: 4, follower: 8 },
  ],
  list_user_collections: [
    { uid: "1", kind: "series" },
    {
      items_lists: {
        series_list: [{ meta: { series_id: 1, name: "Series", total: 20 } }],
      },
    },
  ],
  list_collection_videos: [
    { uid: "1", collection_id: "2" },
    { archives: [v], page: { total: 1 } },
  ],
  list_user_articles: [
    { uid: "1" },
    {
      count: 1,
      articles: [
        { id: 1, title: "Hello", stats: { view: 1 }, publish_time: 3 },
      ],
    },
  ],
  get_article: [
    { cv: "1" },
    {
      title: "Article",
      mid: 2,
      author_name: "A",
      stats: { view: 1, like: 2, favorite: 3 },
    },
  ],
  list_fav_folders: [
    { uid: "1" },
    { list: [{ id: 1, title: "F", media_count: 2 }] },
  ],
  list_fav_items: [
    { fid: "1", query: "x" },
    {
      medias: [{ id: 1, type: 2, title: "Deleted", attr: 1 }],
      has_more: false,
    },
  ],
  get_season: [{ md: "2" }, { media: { season_id: 1 } }, season],
  list_season_filters: [
    {},
    {
      filter: [
        { field: "unsupported", values: [] },
        { field: "area", values: [{ name: "Japan", value: "2" }] },
      ],
      order: [{ field: "3", name: "Views" }],
    },
  ],
  discover_seasons: [
    { type: "film", order: "3" },
    { list: [season], total: 1, has_next: false },
  ],
  get_season_timeline: [
    {},
    [
      {
        date: "01-01",
        day_of_week: 1,
        is_today: 1,
        episodes: [{ title: "A", season_id: 2, pub_time: "12:00" }],
      },
    ],
  ],
  get_season_ranking: [{ day: 7 }, { list: [season] }],
  list_live_areas: [
    {},
    [{ id: 1, name: "parent", list: [{ id: 2, name: "area" }] }],
  ],
  get_live_room: [
    { room: "6" },
    { room_id: 12, uid: 2, short_id: 6 },
    {
      title: "Live",
      area_name: "A",
      online: 32,
      live_status: 1,
      live_time: "00:00",
    },
  ],
};
for (const [name, [args, ...responses]] of Object.entries(fixture))
  it(name + " projects verified upstream shapes", async () => {
    let i = 0;
    const result = await invoke(name, args, async () => responses[i++]);
    expect(i).toBe(responses.length);
    expect(result).not.toHaveProperty("isError");
    const data = JSON.parse(result.content[0].text);
    expect(
      new Ajv({ strict: false }).validate(
        schemas.find((t) => t.name === name)!.outputSchema,
        data,
      ),
    ).toBe(true);
    if (name === "list_user_collections")
      expect(data.items[0].readable).toBe(false);
    if (name === "list_fav_items") expect(data.items[0].available).toBe(false);
    if (name === "get_weekly_videos")
      expect(data).toMatchObject({ issue: 12, freshness: { ttl_sec: 1800 } });
    if (name === "get_live_room") expect(data.room).toBe("12");
  });
it.each([
  ["video", "video", "aid"],
  ["user", "bili_user", "uid"],
  ["bangumi", "media_bangumi", "ss"],
  ["film", "media_ft", "md"],
  ["live_room", "live_room", "room"],
  ["article", "article", "cv"],
])(
  "search %s supports downstream IDs and rejects irrelevant filters",
  async (type, search_type, id) => {
    const item = {
      ...v,
      ...season,
      id: 3,
      mid: 1,
      uid: 1,
      uname: "U",
      author: "A",
      fans: 2,
      play: 1,
      roomid: 4,
      view: 1,
      online: 1,
      live_status: 1,
    };
    const get = vi.fn(async (_: string, p: Record<string, any>) => {
      expect(p.search_type).toBe(search_type);
      return { result: Array(20).fill(item), numResults: 40, numPages: 2 };
    });
    const args = { query: "test", type, offset: 19, limit: 2 };
    const r = await invoke("search", args, get);
    expect(r).toHaveProperty(
      "structuredContent.items.0." + id,
      expect.any(String),
    );
    expect(r).toHaveProperty("structuredContent.next_offset", 21);
    expect(get.mock.calls.map((c) => c[1].page)).toEqual([1, 2]);
    for (const filter of [
      { order: "dm" },
      { duration: 3 },
      { region_id: 36 },
    ]) {
      const reply = await invoke("search", { ...args, ...filter }, get);
      if (type !== "video")
        expect(JSON.parse(reply.content[0].text)).toMatchObject({
          code: "INVALID_ARGUMENTS",
        });
      else expect(reply).not.toHaveProperty("isError");
    }
  },
);
it.each([0, "8.5", 8.5])(
  "filters season score %s across search, directory, ranking and detail",
  async (score) => {
    const item = { ...season, rating: { score }, media_score: { score } };
    for (const [name, args, response] of [
      [
        "search",
        { query: "test", type: "bangumi" },
        { result: [item], numResults: 1, numPages: 1 },
      ],
      ["discover_seasons", { type: "film" }, { list: [item], total: 1 }],
      [
        "get_season_ranking",
        { day: 7 },
        { list: [{ ...season, score: { score } }] },
      ],
      ["get_season", { ss: "1" }, item],
    ] as const) {
      const result = await invoke(name, args, async () => response);
      const data = JSON.parse(result.content[0].text);
      const row = name === "get_season" ? data : data.items[0];
      expect(row.ss).toBe(String(season.season_id));
      if (score === 8.5) expect(row.rating).toBe(score);
      else expect(row).not.toHaveProperty("rating");
    }
  },
);
it("stops on a zero season mapping instead of requesting an undefined episode", async () => {
  const load = vi.fn(async () => ({ media: { season_id: 0 } }));
  const result = await invoke("get_season", { md: "1" }, load);
  expect(JSON.parse(result.content[0].text).code).toBe("NOT_FOUND");
  expect(load).toHaveBeenCalledOnce();
});
it("decodes explicit per-route envelopes and private folders", () => {
  expect(
    decode('{"code":0,"data":null}', "/x/v3/fav/folder/created/list-all"),
  ).toEqual({ list: [] });
  for (const [path, key] of [
    ["/pgc/web/timeline", "result"],
    ["/pgc/season/index/result", "data"],
    ["/main/suggest", "result"],
    ["/main/hotword", "list"],
  ])
    expect(decode(JSON.stringify({ code: 0, [key]: [1] }), path)).toEqual([1]);
});
it("offline IDs, pagination and no external XML entities", () => {
  expect(resolve("https://www.bilibili.com/video/BV1xx411c7mD?p=3")).toEqual({
    bvid: "BV1xx411c7mD",
    part: 3,
  });
  for (const k of ["uid", "cid", "ep", "ss", "md", "room", "fid"])
    expect(resolve(k + "1")).toEqual({ [k]: "1" });
  expect(() =>
    danmaku("<!DOCTYPE i SYSTEM 'file:///invalid'>", {
      cid: "1",
      start: 0,
      duration: 1,
      offset: 0,
      limit: 1,
    }),
  ).toThrow();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const limit = { limit: async () => ({ success: true }) };
const events = vi.fn();
const env = {
  EDGE_IP_GUARD: limit,
  DB: creditDB(),
  IP_SALT: "test",
  EVENTS: { writeDataPoint: events },
  BILIBILI_ORIGIN_KEY: "test",
} as unknown as Env;
const ctx = { waitUntil: (p: Promise<unknown>) => void p } as ExecutionContext;
const url = "https://mcp.isok.dev/mcp/bilibili";
it("official SDK handshake and resolver through fixed gateway", async () => {
  const origin = vi.fn();
  vi.stubGlobal("fetch", origin);
  const client = new Client({ name: "sdk", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), {
      fetch: async (input, init) =>
        gateway.fetch(new Request(String(input), init as any), env, ctx) as any,
    }),
  );
  const { tools } = await client.listTools();
  expect(tools.some((t) => t.name === "resolve_link")).toBe(true);
  expect(tools.every((t) => t.outputSchema)).toBe(true);
  expect(
    (
      await client.callTool({
        name: "resolve_link",
        arguments: { input: "av170001" },
      })
    ).structuredContent,
  ).toMatchObject({ aid: "170001" });
  await client.close();
  expect(origin).not.toHaveBeenCalled();
  expect(
    (await env.DB.prepare("SELECT used FROM ip_windows").all()).results[0],
  ).toMatchObject({ used: 1 });
});
it("queue concurrency, spacing, saturation", async () => {
  vi.useFakeTimers();
  const q = new Queue(),
    signal = new AbortController().signal;
  const starts: number[] = [];
  const p = Array.from({ length: 17 }, () =>
    q.run(async () => {
      starts.push(Date.now());
      await new Promise((r) => setTimeout(r, 1500));
    }, signal),
  );
  await expect(q.run(async () => 1, signal)).rejects.toThrow("429");
  await vi.advanceTimersByTimeAsync(1499);
  expect(starts).toHaveLength(3);
  await vi.runAllTimersAsync();
  await Promise.all(p);
  starts
    .slice(1)
    .forEach((t, i) => expect(t - starts[i]).toBeGreaterThanOrEqual(350));
});
it("does not try a fallback after a hot search risk block", async () => {
  for (const code of [412, -352]) {
    const fetcher = vi
      .fn()
      .mockRejectedValue(new Fault("Rate limited; retry later", code));
    const result = await invoke("get_hot_search", {}, fetcher);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(JSON.parse(result.content[0].text)).toMatchObject({
      code: "RATE_LIMITED",
    });
  }
});
it("single-flights independent anonymous session bootstraps and clears rejected WBI seeds", async () => {
  const first = new AbortController(),
    second = new AbortController();
  const shape = (lengths: number[]) =>
    lengths.map((n) => "a".repeat(n)).join("-");
  const b_3 = shape([8, 4, 4, 4, 22]),
    b_4 = shape([8, 4, 4, 4, 17, 9, 22]) + "==";
  const spi = vi.fn(async () => ({ b_3, b_4 }));
  const a = cookie(spi, first.signal),
    b = cookie(spi, second.signal);
  first.abort();
  await expect(a).rejects.toThrow();
  await expect(b).resolves.toBe("buvid3=" + b_3 + "; buvid4=" + b_4);
  expect(spi).toHaveBeenCalledOnce();
  const url = new URL("https://api.bilibili.com/x");
  await expect(
    sign(url, async () => ({ wbi_img: {} }), second.signal),
  ).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
  const image = "https://i0.hdslb.com/bfs/wbi/" + "a".repeat(32) + ".png";
  await sign(
    url,
    async () => ({ wbi_img: { img_url: image, sub_url: image } }),
    second.signal,
  );
  expect(url.searchParams.get("w_rid")).toMatch(/^[a-f0-9]{32}$/);
});
it("rejects separators and interior padding in SPI identifiers", async () => {
  vi.useFakeTimers();
  for (const b_4 of ["x; other=x", "a=b", "x\r\nHeader: x", "x".repeat(129)]) {
    vi.advanceTimersByTime(21600001);
    await expect(
      cookie(async () => ({ b_3: "a", b_4 }), new AbortController().signal),
    ).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
  }
});
it("rolling minute and cooldown", async () => {
  vi.useFakeTimers();
  const q = new Queue(),
    signal = new AbortController().signal;
  const start = Date.now();
  for (let i = 0; i < 101; i++) {
    const p = q.run(async () => 1, signal);
    await vi.runAllTimersAsync();
    await p;
  }
  expect(Date.now() - start).toBeGreaterThanOrEqual(60000);
  for (const code of [412, -352, 412]) {
    const success = q.run(async () => 1, signal);
    await vi.runAllTimersAsync();
    await success;
    const p = expect(
      q.run(async () => {
        throw new Fault("blocked", code);
      }, signal),
    ).rejects.toThrow("blocked");
    await vi.runAllTimersAsync();
    await p;
  }
  await expect(q.run(async () => 1, signal)).rejects.toThrow("429");
  await vi.advanceTimersByTimeAsync(50000);
  await expect(q.run(async () => 1, signal)).rejects.toMatchObject({
    retry: 250,
  });
  await vi.advanceTimersByTimeAsync(250000);
  expect(await q.run(async () => 1, signal)).toBe(1);
});
function call(tool: string, args: any, key = "fixture", id = 41) {
  const data = {
    jsonrpc: "2.0",
    method: "tools/call",
    id,
    params: { name: tool, arguments: args },
  };
  return remote(AbortSignal.timeout(1000), key, {
    data,
    id,
    tool,
    body: new TextEncoder().encode(JSON.stringify(data)),
    miss: async () => {},
    ctx,
  });
}
function cache() {
  const map = new Map<string, Response>();
  vi.stubGlobal("caches", {
    default: {
      match: async (k: string) => map.get(k)?.clone(),
      put: async (k: string, v: Response) => map.set(k, v),
    },
  });
  return map;
}
it.each([412, 200])(
  "refunds paid short links on HTTP %i risk pages",
  async (status) => {
    const db = creditDB(0);
    await db
      .prepare(
        "INSERT INTO users (id,github_id,github_login,status,created_at,balance) VALUES ('test',1,'test','active',0,1000)",
      )
      .run();
    const balance = async () =>
      (await db.prepare("SELECT balance FROM users").all()).results[0].balance;
    let reserved;
    const fetcher = vi.fn(async () => {
      reserved = await balance();
      return new Response("<html>blocked</html>", { status });
    });
    vi.stubGlobal("fetch", fetcher);
    const res = await metered(
      {
        bill: new Bill(
          db,
          { ipHash: "ip", userId: "test" },
          settings.parse({ ipLimit: 0 }),
        ),
        env: { ...env, DB: db },
        ctx,
        signal: AbortSignal.timeout(1000),
        headers: new Headers(),
        id: 1,
        finish: async (r) => r,
      },
      {
        e: catalog.find((e) => e.slug === "bilibili")!,
        tool: "resolve_link",
        args: { input: "https://b23.tv/test" },
      },
    );
    expect(fetcher).toHaveBeenCalledOnce();
    expect(reserved).toBe(999);
    expect((await res.json<any>()).error.data.retryable).toBe(true);
    expect(await balance()).toBe(1000);
  },
);
it("does not cache an empty second dependency behind a nonempty merged page", async () => {
  const path = "/x/web-interface/popular";
  const origin = vi.fn(async (pn: number) => ({
    list: pn === 1 ? Array(20).fill(v) : [],
    no_more: pn === 2,
  }));
  async function read(offset: number) {
    const deps = new Dependencies();
    const a = { offset, limit: 2 };
    const page = await pages(a, 20, (pn) =>
      deps
        .load(
          "popular:" + pn,
          60,
          AbortSignal.timeout(1000),
          () => origin(pn),
          (data) => nonemptyPage(path, data),
        )
        .then((d) => ({ items: d.list, more: !d.no_more })),
    );
    return deps.finish(page, 60);
  }
  expect(await read(19)).toMatchObject({ returned: 1 });
  expect(await read(20)).toMatchObject({
    returned: 0,
    freshness: { cached: false },
  });
  expect(await read(0)).toMatchObject({ freshness: { cached: true } });
  expect(origin.mock.calls).toEqual([[1], [2], [2]]);
});
it("local IDs and bounded short links without credentials", async () => {
  const map = cache(),
    origin = vi.fn(
      async () =>
        new Response(null, {
          status: 302,
          headers: {
            Location:
              "https://www.bilibili.com/video/av123?p=2&tracking=secret",
          },
        }),
    );
  vi.stubGlobal("fetch", origin);
  for (const input of [
    "https://b23.tv:443/a",
    "https://u@b23.tv/a",
    "https://127.0.0.1/a",
    "http://b23.tv/a",
    "https://b23.tv.evil.test/a?x=1",
    "https://b23.tv@127.0.0.1/a?x=1",
    "https://u@b23.tv/a?x=1",
    "https://b23.tv:8443/a?x=1",
    "http://b23.tv/a?x=1",
    "file://b23.tv/a?x=1",
    "https://b23.tv/a/b",
    "av1?p=0",
    "https://www.bilibili.com/video/av1?aid=2",
  ])
    expect(
      (await call("resolve_link", { input }, "")).headers.get("X-MCP-Outcome"),
    ).toBe("tool_error");
  expect(resolve("https://live.bilibili.com/blanc/123/456")).toEqual({
    room: "123",
  });
  expect(resolve("cv1")).toEqual({ cv: "1" });
  expect(
    (await (await call("resolve_link", { input: "md123" }, "")).json<any>())
      .result.structuredContent,
  ).toMatchObject({ md: "123", freshness: { cached: false, ttl_sec: 0 } });
  expect(origin).not.toHaveBeenCalled();
  for (let i = 0; i < 2; i++)
    expect(
      (
        await (
          await call(
            "resolve_link",
            {
              input: i
                ? "https://b23.tv/abc"
                : "分享 https://b23.tv/abc?share_source=copy&p=9",
            },
            "",
          )
        ).json<any>()
      ).result.structuredContent,
    ).toMatchObject({
      aid: "123",
      part: 2,
      freshness: { cached: !!i, ttl_sec: 86400 },
    });
  expect(origin).toHaveBeenCalledOnce();
  expect(origin).toHaveBeenCalledWith("https://b23.tv/abc", {
    redirect: "manual",
    signal: expect.anything(),
  });
  expect(await [...map.values()][0].text()).not.toContain("secret");
  origin.mockResolvedValueOnce(
    new Response(null, {
      status: 302,
      headers: { Location: "https://www.bilibili.com.evil.test/video/av1" },
    }),
  );
  expect(
    (await call("resolve_link", { input: "https://b23.tv/x" }, "")).headers.get(
      "X-MCP-Outcome",
    ),
  ).toBe("tool_error");
  expect(origin).toHaveBeenCalledTimes(2);
});
import { cachedVideo } from "../../gateway/adapters/bilibili";
const view = {
  aid: 1,
  bvid: "BV1xx411c7mD",
  title: "Test",
  owner: { mid: 2, name: "Author" },
  duration: 32,
  pubdate: 33,
  stat: {
    view: 1,
    coin: 2,
    like: 3,
    share: 4,
    favorite: 5,
    danmaku: 6,
    reply: 7,
  },
  pages: [
    { cid: 3, page: 1, part: "First", duration: 12 },
    { cid: 4, page: 2, part: "Second", duration: 20 },
  ],
};
it("normalizes defaults and preserves remaining HK lifetime", async () => {
  vi.useFakeTimers();
  const map = cache(),
    get = vi.fn(async () => ({ View: view, Tags: [{ tag_name: "test" }] }));
  const result = await invoke("get_video", { video: "av1?p=2" }, get);
  expect(result).toHaveProperty("structuredContent.selected_part.cid", "4");
  expect(
    await invoke("get_video", { video: "av1?p=2", part: 1 }, get),
  ).toHaveProperty("isError", true);
  expect(get).toHaveBeenCalledOnce();
  const origin = vi.fn(async () =>
    Response.json(
      { id: 41, jsonrpc: "2.0", result },
      {
        headers: {
          "X-MCP-Fetched-At": new Date(Date.now() - 50000).toISOString(),
          "X-MCP-Origin-TTL": "120",
          "X-MCP-Cache": "hit",
        },
      },
    ),
  );
  vi.stubGlobal("fetch", origin);
  for (const id of [41, 42]) {
    const r = await call(
      "get_video",
      id === 41
        ? { video: "https://www.bilibili.com/video/av1?p=2" }
        : { offset: 0, limit: 20, part: 2, video: "av1" },
      "test",
      id,
    );
    expect(r.headers.get("X-MCP-Cache")).toBe("hit");
    const msg = await r.json<any>();
    expect(msg.id).toBe(id);
    expect(msg.result.structuredContent.freshness.age_sec).toBe(50);
    expect(JSON.parse(msg.result.content[0].text)).toEqual(
      msg.result.structuredContent,
    );
  }
  expect(origin).toHaveBeenCalledOnce();
  expect(await cachedVideo("av1", 2, "4")).toEqual({
    title: "Test",
    part: "Second",
    author: "Author",
    tags: ["test"],
  });
  expect(await cachedVideo("av1", 2, "3")).toBeUndefined();
  expect(await cachedVideo("av2", 2, "4")).toBeUndefined();
  expect(origin).toHaveBeenCalledOnce();
  expect([...map.keys()][0]).toContain("/__bili/v5/get_video/");
  expect([...map.values()][0].headers.get("Cache-Control")).toBe(
    "public, max-age=70",
  );
});
it("handles related, online, windowed XML, reply pages and native cursor context", async () => {
  expect(
    await invoke("get_related", { video: "av1" }, async () => [view]),
  ).toHaveProperty("structuredContent.items.0.uid", "2");
  expect(
    await invoke("get_online", { video: "av1", cid: "2" }, async () => ({
      total: "10+",
      count: 3,
    })),
  ).toHaveProperty("structuredContent.web_online", "3");
  expect(
    await invoke(
      "get_danmaku",
      { cid: "2", query: "." },
      async () => '<i><d p="2,1">x.</d><d p="1,1">.</d><d p="3,1">x</d></i>',
    ),
  ).toHaveProperty("structuredContent.items", [
    { time: 1, text: "." },
    { time: 2, text: "x." },
  ]);
  const item = {
    rpid: 3,
    mid: 2,
    member: { uname: "A" },
    content: { message: "text" },
    like: 1,
    ctime: 12,
  };
  const get = vi.fn(async () => ({
    replies: [item],
    cursor: { is_end: false, pagination_reply: { next_offset: "opaque" } },
  }));
  const res = await invoke("get_comments", { aid: "1" }, get);
  const cursor = JSON.parse(res.content[0].text).next_cursor;
  expect(cursor).toBeTruthy();
  expect(
    await invoke("get_comments", { aid: "2", cursor }, get),
  ).toHaveProperty("isError", true);
  expect(
    await invoke("get_comments", { aid: "1", limit: 3 }, get),
  ).toHaveProperty("isError", true);
  expect(get).toHaveBeenCalledOnce();
  expect(
    await invoke("get_comment_replies", { aid: "1", root_rpid: "3" }, get),
  ).toHaveProperty("structuredContent.items.0.rpid", "3");
  expect(
    await pages({ offset: 1, limit: 2 }, 2, async (pn) => ({
      items: [pn, pn],
    })),
  ).toMatchObject({ items: [1, 2], next_offset: 3 });
  const map = cache();
  for (const replies of [[item], []]) {
    const result = await invoke("get_comments", { aid: "1" }, async () => ({
      replies,
      cursor: { is_end: true },
    }));
    expect(result).toHaveProperty("structuredContent.freshness.ttl_sec", 0);
    if (replies.length)
      expect(result).toHaveProperty("structuredContent.degraded", true);
    vi.stubGlobal("fetch", async () =>
      Response.json(
        { id: 41, jsonrpc: "2.0", result },
        {
          headers: {
            "X-MCP-Fetched-At": new Date().toISOString(),
            "X-MCP-Origin-TTL": "30",
          },
        },
      ),
    );
    await call("get_comments", { aid: "1" });
    expect(map.size).toBe(0);
  }
});
it("stages validated dependencies, single-flights and ages partial hits", async () => {
  vi.useFakeTimers();
  const load = vi.fn(async () => ({ id: 1 })),
    signal = AbortSignal.timeout(1000);
  const a = new Dependencies(),
    b = new Dependencies();
  await Promise.all([a, b].map((d) => d.load("one", 120, signal, load)));
  expect(load).toHaveBeenCalledOnce();
  a.finish({ items: [] }, 120);
  b.finish({ degraded: true }, 120);
  const d = new Dependencies();
  await d.load("one", 120, signal, load);
  expect(load).toHaveBeenCalledTimes(2);
  d.finish({ items: [1] }, 120);
  vi.advanceTimersByTime(50000);
  const mixed = new Dependencies();
  await mixed.load("one", 120, signal, load);
  await mixed.load("two", 30, signal, load);
  expect(load).toHaveBeenCalledTimes(3);
  expect(mixed.finish({ items: [1] }, 120)).toMatchObject({
    freshness: { cached: false, age_sec: 50, ttl_sec: 80 },
  });
});
it("fits duplicated UTF-8 envelopes without losing cursor rows", () => {
  const items = Array.from({ length: 20 }, (_, i) => ({
    rpid: String(i),
    text: "中文😀".repeat(500),
  }));
  for (const page of [
    { offset: 4, next_offset: null },
    { next_cursor: "opaque" },
  ]) {
    const d: any = fit({ ...page, items, returned: 20 });
    expect(d.truncated).toBe(true);
    expect(
      Buffer.byteLength(
        JSON.stringify({
          structuredContent: d,
          content: [{ type: "text", text: JSON.stringify(d) }],
        }),
      ),
    ).toBeLessThanOrEqual(budget);
    if ("offset" in page) {
      expect(d.next_offset).toBe(4 + d.returned);
      expect(d.returned).toBeLessThan(20);
    } else {
      expect(d.items).toHaveLength(20);
      expect(d.next_cursor).toBe("opaque");
    }
  }
  expect(() => fit({ items, next_cursor: "x".repeat(50000) })).toThrow();
});
