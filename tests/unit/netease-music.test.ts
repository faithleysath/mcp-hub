import { it, expect, vi, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { run } from "../../gateway/codemode";
import { DirectFetchTransport } from "../../servers/netease-music/protocol/transport";
import { createLeasePort } from "../../gateway/policy/leases";
vi.mock("../../gateway/codemode/wasm", () => ({
  default: Reflect.construct(WebAssembly.Module, [
    readFileSync(
      "node_modules/@jitl/quickjs-wasmfile-release-sync/dist/emscripten-module.wasm",
    ),
  ]),
}));
import { fixture } from "./db";
import { migrations } from "../migrations";
import { tools } from "../../servers/netease-music/tools";
import { handlers } from "../../servers/netease-music/tools/handlers";
import { decode } from "../../servers/netease-music/protocol/crypto-eapi";
import { snapshotStore } from "../../servers/netease-music/storage/snapshots";
import { musicCache } from "../../servers/netease-music/storage/cache";
import type { NeteaseContext } from "../../servers/netease-music/ports";
import type { Input } from "../../servers/netease-music/protocol/endpoints";
import { netease, maintenance } from "../../gateway/adapters/netease-music";
import { account } from "../../gateway/adapters/netease-music/account";
import type { Call } from "../../gateway/adapters";
import router, { type Env } from "../../gateway/router";
import { policy } from "../../shared/policy";
import { ready } from "../../gateway/adapters";
const switchState = vi.hoisted(() => ({ enabled: true }));
vi.mock("../../shared/policy", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../shared/policy")>()),
  get neteasePlaybackEnabled() {
    return switchState.enabled;
  },
}));
afterEach(() => {
  switchState.enabled = true;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const range = (size: number) =>
  Array.from({ length: size }, (_, i) => String(i + 1));
const schema = (name: string) =>
  tools.find((t) => t.name === name)!.inputSchemaObj;
it("matches handler annotations, rejects branch mismatches, preserves large ids", () => {
  expect(Object.keys(handlers).sort()).toEqual(tools.map((t) => t.name).sort());
  const writes = [
    "manage_playlist",
    "update_playlist_tracks",
    "update_library",
    "post_feedback",
  ];
  for (const t of tools) {
    const write = writes.includes(t.name);
    expect(t.annotations).toEqual({
      readOnlyHint: !write,
      openWorldHint: true,
      destructiveHint: write,
      idempotentHint: !write || t.name === "update_library",
    });
  }
  expect(decode(Buffer.from('{"id":123456789012345678901234}'), false)).toEqual(
    { id: "123456789012345678901234" },
  );
  for (const [tool, args] of [
    ["get_track", { view: "playback_url", track_ids: Array(6).fill("1") }],
    ["get_track", { view: "detail", track_ids: ["1"], include_yrc: true }],
    ["search_music", { mode: "batch_tracks", queries: Array(11).fill("x") }],
    ["get_playlist", { view: "filter_tracks", playlist_id: "1" }],
    [
      "manage_playlist",
      { action: "delete", playlist_id: "1", confirm_delete: false },
    ],
    [
      "manage_playlist",
      { action: "update_meta", playlist_id: "1", tags: ["invalid"] },
    ],
    [
      "update_playlist_tracks",
      { action: "add", playlist_id: "1", track_ids: ["1", "1"] },
    ],
    ["list_comments", { view: "replies", id: "1", resource_type: "track" }],
    ["post_feedback", { action: "like_comment", id: "1" }],
    ["update_library", { action: "like_track", id: "1", ids: ["2"] }],
  ] as const)
    expect(schema(tool).safeParse(args).success).toBe(false);
  expect(
    schema("get_track").safeParse({ view: "playback_url", track_ids: range(5) })
      .success,
  ).toBe(true);
});
function setup() {
  const { DB, db } = fixture();
  db.exec(migrations("NETEASE_DB").join("\n"));
  let ids = range(2000);
  const request = vi.fn(async (endpoint: string, input: Input) => {
    if (endpoint === "tracks")
      return {
        songs: JSON.parse(String(input.c))
          .reverse()
          .map(({ id }: { id: string }) => ({
            id,
            name: Number(id) % 2 === 0 ? "even" : "odd",
          })),
      };
    if (endpoint === "editTracks") {
      const values: string[] = JSON.parse(String(input.trackIds));
      ids =
        input.op === "update"
          ? values
          : input.op === "add"
            ? [...values, ...ids]
            : ids.filter((x) => !values.includes(x));
      return { code: 200 };
    }
    if (endpoint !== "playlist" && endpoint !== "privatePlaylist")
      throw Error("unexpected");
    return {
      playlist: {
        id: "7",
        userId: "3",
        trackCount: ids.length,
        trackIds: ids.map((id) => ({ id, at: Number(id) })),
      },
    };
  });
  const ctx: NeteaseContext = {
    sessionStatus: "active",
    now: Date.now,
    signal: new AbortController().signal,
    anon: { request },
    publicCache: musicCache(DB, { lane: "anon", binding_epoch: 0 }),
    user: {
      id: "3",
      api: { request },
      status: async () => ({ vip_type: null }),
      cache: musicCache(DB, { lane: "user", binding_epoch: 1 }),
      snapshots: snapshotStore(DB, 1),
      withPlaylistLock: async (run) =>
        run(new AbortController().signal, async () => Date.now() + 45000),
    },
  };
  return {
    ctx,
    db,
    request,
    set: (values: string[]) => {
      ids = values;
    },
    writes: () => request.mock.calls.filter(([k]) => k === "editTracks").length,
  };
}
it("filters 2000 ordered songs before paging, reuses cards and detects version changes", async () => {
  const { ctx, request, set, db } = setup();
  try {
    const args = {
      playlist_id: "7",
      view: "filter_tracks" as const,
      query: "even",
      since: 5,
      limit: 2,
    };
    const first = await handlers.get_playlist(args, ctx);
    expect(first.items.map((x) => x.id)).toEqual(["6", "8"]);
    expect(first.next_offset).toBe(2);
    request.mockClear();
    const last = await handlers.get_playlist(
      { ...args, offset: 996, version: first.version },
      ctx,
    );
    expect(last.items.map((x) => x.id)).toEqual(["1998", "2000"]);
    expect(last.next_offset).toBeNull();
    expect(last.freshness.cached).toBe(true);
    expect(request).not.toHaveBeenCalled();
    await ctx.publicCache.invalidate("playlist:7");
    set(["1"]);
    await expect(
      handlers.get_playlist({ ...args, version: first.version }, ctx),
    ).rejects.toThrow("PLAYLIST_CHANGED");
  } finally {
    db.close();
  }
});
it.each([20, 21])(
  "guards actual removal of %i tracks directly and via undo",
  async (n) => {
    const { ctx, set, writes, db } = setup();
    const edit = (
      a: Omit<
        Parameters<typeof handlers.update_playlist_tracks>[0],
        "playlist_id"
      >,
    ) => handlers.update_playlist_tracks({ ...a, playlist_id: "7" }, ctx);
    try {
      set(["99"]);
      const track_ids = range(n),
        { snapshot_id } = await edit({ action: "add", track_ids });
      if (n > 20) {
        await expect(edit({ action: "undo", snapshot_id })).rejects.toThrow(
          "CONFIRM_BULK",
        );
        await expect(edit({ action: "remove", track_ids })).rejects.toThrow(
          "CONFIRM_BULK",
        );
        expect(writes()).toBe(1);
      }
      await edit({ action: "undo", snapshot_id, confirm_bulk: n > 20 });
      await expect(edit({ action: "undo", snapshot_id })).rejects.toThrow(
        "SNAPSHOT_CONFLICT",
      );
      set([...track_ids, "99"]);
      const removed = await edit({
        action: "remove",
        track_ids,
        confirm_bulk: n > 20,
      });
      set(["100"]);
      await expect(
        edit({ action: "undo", snapshot_id: removed.snapshot_id }),
      ).rejects.toThrow("SNAPSHOT_CONFLICT");
      expect(writes()).toBe(3);
      db.exec("DROP TABLE netease_playlist_snapshots");
      await expect(edit({ action: "add", track_ids })).rejects.toThrow();
      expect(writes()).toBe(3);
    } finally {
      db.close();
    }
  },
);
it("rejects playback before touching any binding without disabling other calls", async () => {
  switchState.enabled = false;
  const touched = vi.fn(() => {
    throw Error("unexpected binding");
  });
  const call = {
    env: new Proxy({}, { get: touched }),
    tool: "get_track",
    id: 1,
    signal: new AbortController().signal,
    data: { params: { arguments: { view: "playback_url", track_ids: ["5"] } } },
  } as Call;
  expect((await netease(call)).inlineError?.code).toBe("TOOL_UNAVAILABLE");
  expect(touched).not.toHaveBeenCalled();
  const { ctx, db } = setup();
  try {
    expect(
      (await handlers.get_track({ view: "detail", track_ids: ["1"] }, ctx))
        .items?.[0]?.id,
    ).toBe("1");
    expect(ready("ai", { DB: {} } as Env)).toBe(true);
  } finally {
    db.close();
  }
});
it("projects read and write results through the registered contracts", async () => {
  const { ctx, db } = setup();
  const track = { id: 6, name: "sample", ar: [{ name: "artist" }] };
  const payloads: Record<string, object> = {
    search: { result: { songs: [track], songCount: 1 } },
    charts: { list: [track] },
    lyrics: { lrc: { lyric: "synthetic" }, yrc: { lyric: "timed" } },
    artist: { data: { artist: track } },
    comments: {
      data: {
        comments: [{ commentId: 8, content: "test" }],
        hasMore: true,
        cursor: "next:token",
      },
    },
    library: {
      playlist: [{ id: 7, userId: 3, specialType: 5, trackCount: 9 }],
    },
    checkLiked: { ids: [6] },
    dailyTracks: { data: { dailySongs: [track] } },
    history: { allData: [{ song: track, playCount: 5 }] },
    create: { playlist: { id: 7 } },
    subscribeArtist: { code: 200 },
    likeComment: { code: 200 },
  };
  const request = vi.fn(async (key: string) => {
    if (!payloads[key]) throw Error(key);
    return payloads[key];
  });
  ctx.anon = { request };
  ctx.user!.api = { request };
  try {
    const cases = [
      [
        "search_music",
        { mode: "tracks", query: "sample" },
        { items: [{ id: "6" }], next_offset: null },
      ],
      ["discover_music", { mode: "charts" }, { items: [{ name: "sample" }] }],
      [
        "get_track",
        { view: "lyrics", track_id: "6", include_yrc: true },
        { lyrics: { yrc: "timed" } },
      ],
      [
        "get_catalog_entity",
        { view: "artist", id: "6" },
        { entity: { id: "6" } },
      ],
      [
        "list_comments",
        { view: "comments", id: "6", resource_type: "track" },
        { items: [{ id: "8" }], next_cursor: expect.any(String) },
      ],
      [
        "get_account_status",
        {},
        { connected: true, liked_playlist_id: "7", liked_count: 9 },
      ],
      [
        "list_library",
        { view: "check_liked", track_ids: ["6", "7"] },
        { items: [{ liked: true }, { liked: false }] },
      ],
      [
        "get_recommendations",
        { mode: "daily_tracks" },
        { items: [{ id: "6" }] },
      ],
      [
        "get_listening_history",
        { view: "profile" },
        { sample_size: 1, artists: [{ name: "artist", tracks: 1 }] },
      ],
      ["manage_playlist", { action: "create", name: "test" }, { id: "7" }],
      ["update_library", { action: "subscribe_artist", id: "6" }, { id: "6" }],
      [
        "post_feedback",
        {
          action: "like_comment",
          resource_type: "track",
          id: "6",
          comment_id: "8",
        },
        { id: "6" },
      ],
    ] as const;
    for (const [name, args, expected] of cases) {
      const def = tools.find((t) => t.name === name)!;
      const run = handlers[name] as (
        input: object,
        c: NeteaseContext,
      ) => Promise<object>;
      const result = def.output.parse(
        await run(def.inputSchemaObj.parse(args), ctx),
      );
      expect(result, name).toMatchObject(expected);
      if ("next_cursor" in result && result.next_cursor) {
        await expect(
          handlers.list_comments(
            {
              view: "comments",
              resource_type: "track",
              id: "7",
              cursor: result.next_cursor,
            },
            ctx,
          ),
        ).rejects.toThrow();
      }
    }
  } finally {
    db.close();
  }
});
it.each([
  "timeout",
  "readback",
  "commit",
  "external",
  "rebind",
  "superseded",
  "not applied",
  "rebind during read",
  "lost before read",
  "expired in batch",
  "undo expired",
] as const)("fences uncertain playlist edits: %s", async (scenario) => {
  const main = fixture(),
    music = fixture();
  try {
    music.db.exec(migrations("NETEASE_DB").join("\n"));
    let now = Math.ceil(Date.now() / 1000) * 1000;
    for (const f of [main, music])
      f.db.function("unixepoch", (_precision) => now / 1000);
    const env = {
      DB: main.DB,
      NETEASE_DB: music.DB,
      CREDENTIAL_ENC_KEY: Buffer.alloc(32, 7).toString("base64"),
    } as Env;
    const bind = () =>
      account(env).port.connectCookie(async () => ({
        account_id: "3",
        display_name: null,
        credentials: { MUSIC_U: "synthetic-test-session" },
      }));
    await bind();
    const store = snapshotStore(music.DB, 1);
    const original = ["1", "2"],
      target = ["2", "1"];
    const undo = scenario === "undo expired";
    let source = "";
    if (undo) {
      source = await store.prepare("7", "reorder", target, original);
      expect(await store.confirm("7", source, original, now + 45000)).toBe(
        true,
      );
    }
    let ids = original,
      writes = 0,
      reads = 0,
      newHolder: string | undefined;
    async function takeover() {
      if (scenario === "lost before read")
        main.db.exec("UPDATE leases SET expires_at=0");
      else now += 45000;
      const next = await createLeasePort(main.DB, "netease-music")(
        "playlists",
        45000,
      );
      newHolder = next?.holder;
    }
    vi.spyOn(DirectFetchTransport.prototype, "send").mockImplementation(
      async ({ endpoint }) => {
        if (endpoint === "privatePlaylist") {
          reads++;
          if (reads === 2 && scenario === "rebind during read") await bind();
          if (reads === 2 && scenario === "readback")
            throw Error("read failed");
          return {
            data: {
              code: 200,
              playlist: {
                id: "7",
                name: "sample",
                userId: "3",
                trackCount: ids.length,
                trackIds: ids.map((id) => ({ id })),
              },
            },
            cookies: [],
          };
        }
        if (endpoint !== "editTracks") throw Error("unexpected");
        writes++;
        if (scenario !== "not applied") ids = ids.toReversed();
        if (scenario === "lost before read") await takeover();
        if (
          writes === 1 &&
          [
            "timeout",
            "external",
            "rebind",
            "superseded",
            "not applied",
          ].includes(scenario)
        )
          throw new DOMException("timeout", "TimeoutError");
        return { data: { code: 200 }, cookies: [] };
      },
    );
    const batch = music.DB.batch.bind(music.DB);
    let intercepted = false;
    vi.spyOn(music.DB, "batch").mockImplementation(async (statements) => {
      if (reads === 2 && !intercepted) {
        intercepted = true;
        if (scenario === "commit") throw Error("commit failed");
        if (scenario === "expired in batch" || undo) await takeover();
      }
      return batch(statements);
    });
    const args = undo
      ? { action: "undo", snapshot_id: source }
      : { action: "reorder", track_ids: target };
    const call = (
      tool: string,
      input: object,
      signal = new AbortController().signal,
    ) =>
      netease({
        env,
        signal,
        tool,
        id: 1,
        internal: true,
        data: { params: { arguments: { playlist_id: "7", ...input } } },
      } as Call);
    await expect(
      run(
        "return await hub.netease_music.update_playlist_tracks(" +
          JSON.stringify({ ...args, playlist_id: "7" }) +
          ")",
        (_, tool, input, signal) => call(tool, input, signal),
      ),
    ).rejects.toMatchObject({
      receipt: { unconfirmed: 1, calls: [{ status: "unconfirmed" }] },
    });
    expect(writes).toBe(1);
    const pending = await store.pending("7");
    expect(pending).toBeTruthy();
    expect((await store.list()).map((x) => x.snapshot_id)).toEqual(
      undo ? [source] : [],
    );
    if (
      ["lost before read", "expired in batch", "undo expired"].includes(
        scenario,
      )
    ) {
      expect(newHolder).toBeTruthy();
      expect(
        main.db
          .prepare(
            "SELECT holder FROM leases WHERE key='app:netease-music:playlists'",
          )
          .get()?.holder,
      ).toBe(newHolder);
      if (scenario !== "lost before read") expect(intercepted).toBe(true);
      return;
    }
    if (scenario === "rebind during read") expect(intercepted).toBe(false);
    if (scenario === "external") ids = ["9"];
    if (scenario === "rebind") await bind();
    let newer = "";
    if (scenario === "superseded") {
      newer = await store.prepare("7", "reorder", original, target);
      expect(await store.confirm("7", newer, target, now + 45000)).toBe(true);
      expect(
        await store.confirm("7", pending!.snapshot_id, target, now + 45000),
      ).toBe(false);
    }
    const cache = musicCache(music.DB, { lane: "user", binding_epoch: 1 });
    const miss = await cache.lookup("playlist:7", "tracks", "");
    if (!miss.hit) await miss.fill(target.map((id) => ({ id })));
    const check = async (view: string) => {
      const res = await call("get_playlist", {
        private: true,
        view,
        ...(view === "filter_tracks" ? { since: 1 } : {}),
      });
      expect(res.inlineError).toBeUndefined();
    };
    await check(scenario === "readback" ? "detail" : "filter_tracks");
    await check("detail");
    expect(writes).toBe(1);
    const ready = await store.list();
    if (
      [
        "external",
        "not applied",
        "rebind",
        "rebind during read",
        "superseded",
      ].includes(scenario)
    ) {
      expect(ready.map((x) => x.snapshot_id)).toEqual(newer ? [newer] : []);
      expect(await snapshotStore(music.DB, 2).list()).toEqual([]);
      if (scenario === "external" || scenario === "not applied")
        expect(await store.pending("7")).toBeNull();
      return;
    }
    expect(ready.map((x) => x.snapshot_id)).toEqual([pending!.snapshot_id]);
    const res = await call("update_playlist_tracks", {
      action: "undo",
      snapshot_id: pending!.snapshot_id,
    });
    expect(res.inlineError).toBeUndefined();
    expect(ids).toEqual(original);
    expect(writes).toBe(2);
  } finally {
    main.db.close();
    music.db.close();
  }
});
it("never labels a dispatched timeout as a local rejection", async () => {
  const { DB, db } = fixture();
  db.exec(migrations("NETEASE_DB").join("\n"));
  const env = {
    DB,
    NETEASE_DB: DB,
    CREDENTIAL_ENC_KEY: Buffer.alloc(32, 7).toString("base64"),
  } as Env;
  const invoke = (args: object) =>
    netease({
      env,
      signal: new AbortController().signal,
      id: 1,
      tool: "manage_playlist",
      data: { params: { arguments: args } },
    } as Call);
  const upstream = vi
    .fn()
    .mockRejectedValue(new DOMException("timeout", "TimeoutError"));
  vi.stubGlobal("fetch", upstream);
  try {
    const create = { action: "create", name: "test" };
    expect((await invoke(create)).inlineError).toMatchObject({
      noWrite: true,
      reason: "connect",
      hint: expect.stringContaining("/servers/netease-music"),
    });
    await account(env).port.connectCookie(async () => ({
      account_id: "7",
      display_name: null,
      credentials: { MUSIC_U: "synthetic-test-session" },
    }));
    expect(
      (await invoke({ action: "delete", playlist_id: "7" })).inlineError
        ?.noWrite,
    ).toBe(true);
    expect(upstream).not.toHaveBeenCalled();
    const failed = await invoke(create);
    expect(failed.inlineError).not.toHaveProperty("noWrite");
    expect(failed.headers.has("Retry-After")).toBe(false);
    expect(
      JSON.parse(JSON.parse(await failed.text()).result.content[0].text)
        .retryable,
    ).toBe(false);
    expect(upstream).toHaveBeenCalledOnce();
  } finally {
    db.close();
  }
});
it("checks short links at every hop without credentials or query leakage", async () => {
  const { ctx, db } = setup();
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { Location: "https://example.com/" },
      }),
    )
    .mockResolvedValueOnce(
      new Response(null, {
        status: 302,
        headers: { Location: "https://music.163.com/song?id=9&secret=test" },
      }),
    );
  vi.stubGlobal("fetch", fetch);
  try {
    const resolve = () =>
      handlers.get_catalog_entity(
        { view: "resolve_link", link: "https://163cn.tv/abc?secret=test" },
        ctx,
      );
    await expect(resolve()).rejects.toThrow("INVALID_ARGUMENTS");
    const result = await resolve();
    expect(result.id).toBe("9");
    expect(JSON.stringify(result)).not.toContain("secret");
    for (const [url, init] of fetch.mock.calls) {
      expect(String(url)).toBe("https://163cn.tv/abc");
      expect(init.redirect).toBe("manual");
      expect(init.headers.has("Cookie")).toBe(false);
    }
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally {
    db.close();
  }
});
it("preserves later hourly work after independent failures", async () => {
  const { DB, db } = fixture();
  db.exec(migrations("NETEASE_DB").join("\n"));
  const reconcileFromCron = vi.fn(async () => {
    throw Error();
  });
  const env = {
    DB,
    NETEASE_DB: DB,
    CREDENTIAL_ENC_KEY: Buffer.alloc(32, 4).toString("base64"),
    TOMATO_RUNTIME: { idFromName: () => 1, get: () => ({ reconcileFromCron }) },
  } as unknown as Env;
  const refresh = vi.spyOn(maintenance, "refresh"),
    snapshots = vi.spyOn(maintenance, "snapshots");
  vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await account(env).port.status();
    db.exec(
      "DROP TABLE oauth_requests;DROP TABLE netease_cache;INSERT INTO app_auth_sessions(slug,attempt_id,owner_hash,base_binding_epoch,status,expires_at,next_poll_at,updated_at) VALUES('netease-music','a','owner',0,'expired',0,0,0)",
    );
    await expect(
      router.scheduled({} as ScheduledController, env),
    ).rejects.toThrow();
    expect(reconcileFromCron).toHaveBeenCalledOnce();
    expect(db.prepare("SELECT * FROM app_auth_sessions").all()).toEqual([]);
    expect(snapshots).toHaveBeenCalledOnce();
    expect(refresh).toHaveBeenCalledOnce();
    policy.services["netease-music"] = { enabled: false };
    expect(ready("netease-music", env)).toBe(false);
  } finally {
    delete policy.services["netease-music"];
    db.close();
  }
});
