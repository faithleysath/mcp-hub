import { it, expect, vi, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import { run } from "../../gateway/codemode";
import { Telemetry } from "../../gateway/observability/telemetry";
import { observedEndpoints, observe } from "../../shared/drift";
import { MusicError } from "../../servers/netease-music/errors";
import { trackDetails } from "../../servers/netease-music/tools/playlist";
import { createProtocol } from "../../servers/netease-music/protocol/lanes";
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
import { toolPolicy } from "../../shared/mcp";
import { card } from "../../servers/netease-music/tools/common";
import { handlers } from "../../servers/netease-music/tools/handlers";
import * as webProtocol from "../../servers/netease-music/protocol/crypto-weapi";
import { decode } from "../../servers/netease-music/protocol/crypto-eapi";
import { snapshotStore } from "../../servers/netease-music/storage/snapshots";
import { musicCache } from "../../servers/netease-music/storage/cache";
import type { NeteaseContext } from "../../servers/netease-music/ports";
import type { Input } from "../../servers/netease-music/protocol/endpoints";
import { netease } from "../../gateway/adapters/netease-music";
import { account } from "../../gateway/adapters/netease-music/account";
import type { Call } from "../../gateway/adapters";
import router, { type Env } from "../../gateway/router";
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const range = (size: number) =>
  Array.from({ length: size }, (_, i) => String(i + 1));
const schema = (name: string) =>
  tools.find((t) => t.name === name)!.inputSchemaObj;
it("projects history, unread and shared events without leaking private metadata", async () => {
  const { ctx, db } = setup();
  const row = {
    commentId: 5,
    time: 99,
    likedCount: 42,
    content: "hello",
    resourceType: 4,
    threadId: "R_SO_4_77",
    resourceInfo: JSON.stringify({
      name: "song",
      artists: [{ name: "artist" }],
      avatarUrl: "private-marker",
    }),
    ipLocation: "private-marker",
  };
  const request = vi.fn(async (key: string, args: Input) => {
    if (key === "unread") return { comment: 0, msg: 2 };
    if (key === "events")
      return {
        event: [
          {
            id: 2,
            pics: [{}],
            info: { threadId: "A_EV_2_2_3", liked: true },
            json: JSON.stringify({ program: { id: 3, name: "test" } }),
          },
        ],
      };
    if (key === "msgComments")
      return {
        comments: [
          {
            ...row,
            resourceType: "4",
            resourceJson: JSON.stringify({
              name: "song",
              id: 77,
              resourceType: "4",
            }),
            parentCommentId: 8,
            beRepliedContent: "parent",
          },
        ],
      };
    return {
      data: args.time
        ? { comments: null, hotComments: null }
        : { hasMore: true, comments: [row], hotComments: Array(15).fill(row) },
    };
  });
  ctx.user!.api = { request };
  try {
    const call = async (args: Parameters<typeof handlers.list_messages>[0]) => {
      const value = await handlers.list_messages(args, ctx);
      tools.find((t) => t.name === "list_messages")!.output.parse(value);
      expect(JSON.stringify(value)).not.toContain("private-marker");
      return value;
    };
    const first = await call({ view: "comment_history" });
    expect(first.hot_comments).toHaveLength(15);
    expect(first.history?.[0]).toMatchObject({
      liked_count: 42,
      resource: { type: "track", id: "77", artist: "artist" },
    });
    expect(request.mock.calls[0]).toMatchObject([
      "commentHistory",
      expect.objectContaining({
        user_id: "3",
        time: 0,
        compose_hot_comment: "true",
        compose_reminder: "true",
      }),
      expect.anything(),
    ]);
    await expect(
      call({ view: "comment_history", cursor: first.next_cursor! }),
    ).rejects.toThrow("INVALID_RESPONSE");
    expect(request.mock.calls.at(-1)?.[1].time).toBe(99);
    expect((await call({ view: "unread" })).unread).toMatchObject({
      comments: 0,
      private_messages: 2,
      notices: null,
    });
    expect((await call({ view: "comments" })).items[0]).toMatchObject({
      parent_comment_id: "8",
      be_replied_content: "parent",
      resource_type: "track",
      resource: { type: "track", id: "77" },
    });
    expect((await call({ view: "events" })).items[0]).toMatchObject({
      resource: { type: "program" },
      thread_id: "A_EV_2_2_3",
      pic_count: 1,
      liked: true,
    });
  } finally {
    db.close();
  }
});
it("pages followers without trusting offset or more, and completes MV counts only on a known last page", async () => {
  const { ctx, db } = setup();
  const people = range(17).map((userId) => ({
    userId,
    nickname: "fan",
    encryptUserId: "private-marker",
  }));
  const request = vi.fn(async (key: string, a: Input) => {
    if (key === "followers")
      return { followeds: people.slice(0, Number(a.limit)), more: false };
    if (key === "savedMvs")
      return { data: [{ id: 4 }, { id: 5 }], hasMore: false };
    if (key === "cloud")
      return {
        data: [
          {
            songId: 4,
            matchType: "unmatched",
            simpleSong: { id: 4, name: "self" },
          },
        ],
      };
    throw Error(key);
  });
  ctx.user!.api = { request };
  try {
    for (const limit of [1, 3]) {
      let offset: number | null = 0;
      const ids: string[] = [];
      while (offset !== null) {
        const result: Awaited<ReturnType<typeof handlers.list_library>> =
          await handlers.list_library(
            { view: "followers", limit, offset },
            ctx,
          );
        expect(request.mock.calls.at(-1)?.[1]).toMatchObject({
          offset: 0,
          limit: offset + limit + 1,
        });
        expect(JSON.stringify(result)).not.toContain("private-marker");
        ids.push(...result.items.map((x) => x.id));
        expect(result.next_offset).toBe(ids.length < 17 ? ids.length : null);
        offset = result.next_offset;
      }
      expect(ids).toEqual(range(17));
    }
    expect(
      await handlers.list_library({ view: "mvs", offset: 3, limit: 3 }, ctx),
    ).toMatchObject({ next_offset: null, total_count: 5 });
    request.mockResolvedValueOnce({
      followeds: people.slice(0, 5),
      more: true,
    });
    expect(
      await handlers.list_library(
        { view: "followers", offset: 3, limit: 3 },
        ctx,
      ),
    ).toMatchObject({ items: [{ id: "4" }, { id: "5" }], next_offset: 5 });
    const cloud = await handlers.list_library({ view: "cloud" }, ctx);
    expect(cloud.items[0]).toMatchObject({ match_type: "unmatched" });
    expect(cloud.items[0]).not.toHaveProperty("matched_song_id");
    expect(cloud.items[0]).not.toHaveProperty("matched_song_name");
  } finally {
    db.close();
  }
});
it("requires explicit social confirmation before following or unfollowing a different account", async () => {
  const { ctx, db } = setup(),
    request = vi.fn(async (_key: string, _args: Input) => ({ data: true }));
  ctx.user!.api = { request };
  try {
    for (const [action, endpoint] of [
      ["follow_user", "followUser"],
      ["unfollow_user", "unfollowUser"],
    ] as const) {
      const target = { action, id: "8" };
      const confirmed = { ...target, confirm_follow: true };
      const input = schema("update_library");
      for (const bad of [
        target,
        { ...target, confirm_follow: false },
        { action, confirm_follow: true },
        { ...confirmed, confirm_avatar: true },
        { ...confirmed, action: "like_track" },
      ])
        expect(input.safeParse(bad).success).toBe(false);
      expect(input.safeParse(confirmed).success).toBe(true);
      await expect(handlers.update_library(target, ctx)).rejects.toThrow(
        "INVALID_ARGUMENTS",
      );
      await expect(
        handlers.update_library({ ...confirmed, id: "3" }, ctx),
      ).rejects.toThrow("INVALID_ARGUMENTS");
      expect(request).not.toHaveBeenCalled();
      expect(await handlers.update_library(confirmed, ctx)).toMatchObject({
        id: "8",
        lane: "user",
      });
      expect(request.mock.calls).toEqual([[endpoint, { id: "8" }, ctx.signal]]);
      request.mockResolvedValueOnce({ data: false });
      await expect(handlers.update_library(confirmed, ctx)).rejects.toThrow(
        "UPSTREAM_REJECTED",
      );
      expect(request).toHaveBeenCalledTimes(2);
      request.mockClear();
    }
  } finally {
    db.close();
  }
});
it("uses guest discovery envelopes, local feed windows, and advancing upstream cursors", async () => {
  const { ctx, db } = setup();
  const row = { id: 1, name: "first" },
    rows = [row, { id: 2, name: "second" }];
  const payload: Record<string, unknown> = {
    styleHead: { data: { tagId: 1, name: "genre", songNum: 3 } },
    styleAlbums: { data: { albums: rows, page: { more: true, total: 8 } } },
    styleArtists: { data: { artists: rows, page: { more: false, total: 2 } } },
    stylePlaylists: {
      data: {
        playlist: [{ ...row, songCount: 3 }],
        page: { more: false, total: 1 },
      },
    },
    topArtists: { artists: rows, more: true },
    artistMvs: { mvs: rows, hasMore: true },
    topMvs: { data: rows, hasMore: true },
    firstMvs: { data: rows },
    similarArtists: { artists: rows },
    similarMvs: { mvs: rows },
    similarPlaylists: { playlists: rows },
    podcastCategories: { categories: rows },
    topPodcasts: { toplist: rows },
    recommendedPodcasts: { djRadios: rows },
    topPrograms: { toplist: rows.map((program) => ({ program })) },
    pickedSongs: { result: rows.map((song) => ({ song })) },
    pickedPrograms: { result: rows.map((program) => ({ program })) },
    pickedMvs: { result: rows },
    pickedPlaylists: { result: rows },
    exclusive: { result: rows },
    artistBio: {
      briefDesc: "artist",
      introduction: [{ ti: "life", txt: "bio" }],
    },
    voiceLyric: { data: { lyricUrl: "http://d1.music.126.net/test" } },
    playlistDynamic: {
      playCount: 5,
      bookedCount: 4,
      commentCount: 3,
      shareCount: 2,
    },
    highQuality: { playlists: rows, lasttime: 42, more: true },
    search: {
      result: {
        queryRewriteInfo: { type: "query_correct", rewriteQuery: "fixed" },
        songs: rows,
      },
    },
    suggestions: {
      result: { songs: rows, artists: rows, albums: rows, playlists: rows },
    },
    userEvents: {
      events: [
        {
          id: 1,
          info: { threadId: "A_EV_2_1_2" },
          user: { avatarUrl: "private-marker" },
        },
      ],
      more: true,
      lasttime: 99,
    },
    wiki: {
      data: {
        blocks: [
          {
            code: "SONG_PLAY_ABOUT_SIMILAR_SONG",
            creatives: [
              {
                resources: [
                  {
                    resourceType: "SONG",
                    resourceId: "8",
                    uiElement: { mainTitle: { title: "related" } },
                  },
                ],
              },
            ],
          },
        ],
      },
    },
    relations: {
      data: {
        blocks: [
          {
            rnData: {
              moreVersionSongs: [
                { id: 8, name: "version", artistNames: ["artist"] },
              ],
              simPlaylist: [
                { playlistId: 7, name: "list", playCount: 9, trackCount: 3 },
              ],
            },
          },
        ],
      },
    },
  };
  const request = vi.fn(async (key: string, _args: Input) => payload[key]);
  ctx.anon = { request };
  const call = async (name: keyof typeof handlers, args: object) => {
    const def = tools.find((t) => t.name === name)!;
    return def.output.parse(
      await handlers[name](def.inputSchemaObj.parse(args) as never, ctx),
    );
  };
  try {
    for (const mode of [
      "style_head",
      "style_albums",
      "style_artists",
      "style_playlists",
      "top_artists",
      "artist_mvs",
      "top_mvs",
      "first_mvs",
      "similar_artists",
      "similar_mvs",
      "similar_playlists",
      "podcast_categories",
      "top_podcasts",
      "recommended_podcasts",
      "top_programs",
      "picked_songs",
      "picked_programs",
      "picked_playlists",
      "picked_mvs",
      "exclusive",
    ]) {
      const args = mode.startsWith("style_")
        ? { style_id: "1" }
        : mode.startsWith("similar_") || mode === "artist_mvs"
          ? { id: "1" }
          : {};
      expect(await call("discover_music", { mode, ...args })).toMatchObject({
        lane: "anon",
        items: expect.arrayContaining([expect.objectContaining({ id: "1" })]),
      });
    }
    expect(
      await call("discover_music", {
        mode: "top_programs",
        offset: 1,
        limit: 1,
      }),
    ).toMatchObject({ items: [{ id: "2" }], next_offset: null });
    const mode = "highquality_playlists";
    expect(await call("discover_music", { mode, limit: 2 })).toMatchObject({
      next_before: 42,
      next_offset: null,
    });
    await expect(call("discover_music", { mode, before: 42 })).rejects.toThrow(
      "INVALID_RESPONSE",
    );
    payload.highQuality = { playlists: [{ id: 3 }], more: false };
    expect(await call("discover_music", { mode, before: 42 })).toMatchObject({
      items: [{ id: "3" }],
      next_before: null,
    });
    expect(request.mock.calls.at(-1)?.[1]).toMatchObject({ lasttime: 42 });
    expect(
      await call("get_catalog_entity", { view: "artist_intro", id: "1" }),
    ).toMatchObject({ introduction: "artist\nlife\nbio" });
    expect(
      await call("get_catalog_entity", { view: "voice_lyric", id: "1" }),
    ).toMatchObject({ lyric_url: "http://d1.music.126.net/test" });
    expect(
      await call("get_playlist", { view: "dynamic", playlist_id: "1" }),
    ).toMatchObject({
      items: [
        {
          subscribed_count: 4,
          play_count: 5,
          comment_count: 3,
          share_count: 2,
        },
      ],
    });
    expect(
      await call("get_track", { view: "wiki", track_id: "1" }),
    ).toMatchObject({ relations: [{ id: "8", type: "similar" }] });
    expect(
      await call("get_track", { view: "relations", track_id: "1" }),
    ).toMatchObject({
      relations: [{ artists: ["artist"] }, { play_count: 9, track_count: 3 }],
    });
    expect(
      await call("search_music", { query: "test", mode: "tracks" }),
    ).toMatchObject({ corrected_query: "fixed" });
    expect(
      await call("search_music", {
        query: "test",
        mode: "suggest_entities",
        limit: 4,
      }),
    ).toMatchObject({
      items: ["track", "artist", "album", "playlist"].map((resource_type) => ({
        resource_type,
      })),
    });
    const events = await handlers.list_messages(
      { view: "events", uid: "1" },
      ctx,
    );
    expect(events.lane).toBe("anon");
    expect(JSON.stringify(events)).not.toContain("private-marker");
    await call("list_messages", {
      view: "events",
      uid: "1",
      cursor: events.next_cursor,
    });
    expect(request.mock.calls.at(-1)?.[1]).toMatchObject({ id: "1", time: 99 });
    await expect(
      call("list_messages", {
        view: "events",
        uid: "2",
        cursor: events.next_cursor,
      }),
    ).rejects.toThrow("INVALID_ARGUMENTS");
  } finally {
    db.close();
  }
});
it("keeps music specifications separate, respects selected pages and uses only mocked MV writes", async () => {
  const { ctx, db } = setup();
  const songs = range(30).map((id) => ({ id, name: "song" + id }));
  const data: Record<string, unknown> = {
    styleSongs: { data: { songs, page: { more: true } } },
    categoryPodcasts: { djRadios: songs.slice(0, 14), count: 1000 },
    search: { result: { djRadios: songs.slice(0, 10), djRadiosCount: 10 } },
    qualitySpecs: {
      data: {
        songId: "1",
        l: { br: 128001, fid: 0, vd: -4.3, sr: 44100, bitDepth: 99 },
        sks: [{ it: "ste" }],
        vis: [{ it: "vi" }],
      },
    },
    playback_url: {
      data: [
        {
          id: 1,
          code: 403,
          sr: 48000,
          type: "av3a",
          encodeType: "mp3",
          peak: 0.6,
          gain: -2.5,
          freeTrialPrivilege: { listenType: 1 },
        },
      ],
    },
    savedMvs: { data: [{ id: 7, name: "mv" }] },
    subscribeMv: {},
    unsubscribeMv: {},
    subscribePodcast: {},
    unsubscribePodcast: {},
    cloud: {
      data: songs.slice(0, 2),
      size: "120",
      maxSize: "9007199254740993",
      hasMore: true,
    },
    history: {
      weekData: [
        {
          playCount: 5,
          song: {
            id: 2,
            al: { id: 6, name: "sample" },
            publishTime: Date.UTC(2018, 0, 1),
          },
        },
      ],
    },
    episode: { program: { id: 3, name: "ep", radio: { id: 6, name: "show" } } },
    artist: {
      artist: { id: 3, name: "a" },
      identify: { imageDesc: "singer" },
      user: { userId: 8 },
    },
    album: { album: { id: 3, subType: "live", paid: false }, songs: [] },
    comments: { data: { comments: [], hasMore: false } },
  };
  const request = vi.fn(async (key: string, _args: Input) => data[key]);
  ctx.anon = { request };
  ctx.user!.api = { request };
  const call = async (name: keyof typeof handlers, args: object) => {
    const def = tools.find((t) => t.name === name)!;
    return def.output.parse(
      await handlers[name](def.inputSchemaObj.parse(args) as never, ctx),
    );
  };
  try {
    expect(
      await call("discover_music", {
        mode: "style_songs",
        style_id: "1",
        offset: 29,
        limit: 5,
        sort: 2,
      }),
    ).toMatchObject({
      items: [{ id: "30" }],
      next_offset: null,
      total_count: 30,
    });
    expect(
      await call("discover_music", {
        mode: "podcasts",
        category_id: "6",
        limit: 10,
      }),
    ).toMatchObject({
      total_count: 1000,
      next_offset: 10,
      items: expect.any(Array),
    });
    expect(request.mock.calls.at(-1)?.[1]).toMatchObject({ cateId: "6" });
    expect(
      await call("search_music", { mode: "podcasts", query: "show", limit: 2 }),
    ).toMatchObject({ total_count: 10 });
    expect(
      await call("search_music", {
        mode: "podcasts",
        query: "show",
        limit: 2,
        offset: 2,
      }),
    ).toMatchObject({
      items: [{ id: "3" }, { id: "4" }],
      next_offset: 4,
      total_count: 10,
    });
    const specs = await call("get_track", {
      view: "quality_specs",
      track_id: "1",
    });
    expect(specs).toMatchObject({
      specs: [{ fid: 0, vd: -4.3 }, { it: "ste" }, { it: "vi" }],
    });
    expect(JSON.stringify(specs)).not.toContain("bitDepth");
    expect(
      await call("get_track", {
        view: "playback_url",
        track_ids: ["1"],
        quality: "vivid",
        immerse_type: "vi",
      }),
    ).toMatchObject({
      playback: [
        {
          url: null,
          code: 403,
          sr: 48000,
          listen_type: 1,
          type: "av3a",
          encode_type: "mp3",
        },
      ],
    });
    expect(request.mock.calls.at(-1)?.[1]).toMatchObject({
      encodeType: "mp3",
      immerseType: "vi",
    });
    expect(
      await call("list_library", { view: "cloud", query: "song2" }),
    ).toMatchObject({
      items: [{ id: "2" }],
      used_bytes: 120,
      max_bytes: null,
      next_offset: 20,
    });
    expect(await call("list_library", { view: "mvs" })).toMatchObject({
      items: [{ id: "7" }],
    });
    for (const action of ["subscribe", "unsubscribe"]) {
      await call("update_library", { action: action + "_mv", id: "7" });
      expect(request.mock.calls.at(-1)?.slice(0, 2)).toEqual([
        action + "Mv",
        { mvId: "7", mvIds: '["7"]' },
      ]);
      await call("update_library", { action: action + "_podcast", id: "7" });
      expect(request.mock.calls.at(-1)?.slice(0, 2)).toEqual([
        action + "Podcast",
        { id: "7" },
      ]);
    }
    expect(
      await call("get_listening_history", {
        view: "profile",
        uid: "4",
        scope: "top_week",
      }),
    ).toMatchObject({
      scope: "top_week",
      top_albums: [{ id: "6", plays: 5 }],
      decades: [{ decade: 2010, plays: 5 }],
    });
    expect(request.mock.calls.at(-1)?.[1]).toEqual({ uid: "4", type: 1 });
    for (const [view, entity] of Object.entries({
      artist: { artist_uid: "8", certification: "singer" },
      podcast_episode: { podcast_id: "6", podcast_name: "show" },
      album: { sub_type: "live", paid: false },
    }))
      expect(await call("get_catalog_entity", { view, id: "3" })).toMatchObject(
        { entity },
      );
    await call("list_comments", {
      view: "comments",
      resource_type: "event",
      id: "A_EV_2_2_3",
    });
    expect(request.mock.calls.at(-1)?.[1].threadId).toBe("A_EV_2_2_3");
  } finally {
    db.close();
  }
});
it("matches handler annotations, rejects branch mismatches, preserves large ids", () => {
  expect(Object.keys(handlers).sort()).toEqual(tools.map((t) => t.name).sort());
  for (const t of tools) {
    expect(t.effect, t.name).toBeDefined();
    expect(t.annotations, t.name).toEqual({
      readOnlyHint: !t.effect.write,
      destructiveHint: t.effect.write?.destructive ?? false,
      idempotentHint: t.effect.write?.idempotent ?? true,
      openWorldHint: t.effect.openWorld,
    });
    if (t.effect.write)
      expect(toolPolicy(t.annotations!).allowReplay, t.name).toBe(false);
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
    ["list_messages", { view: "private_history" }],
    ["list_messages", { view: "private_users", uid: "1" }],
    ["list_messages", { view: "comments", limit: 31 }],
    ["list_messages", { view: "events", limit: 0 }],
    ["manage_playlist", { action: "make_public", playlist_id: "1" }],
    [
      "manage_playlist",
      { action: "make_public", playlist_id: "1", confirm_public: false },
    ],
    [
      "manage_playlist",
      { action: "recover", playlist_id: "1", confirm_public: true },
    ],
    [
      "post_feedback",
      { action: "like_episode", id: "1", resource_type: "episode" },
    ],
    ["post_feedback", { action: "unlike_episode", id: "1", comment_id: "1" }],
    ["post_feedback", { action: "like_comment", id: "1" }],
    ["update_library", { action: "like_track", id: "1", ids: ["2"] }],
    ["update_library", { action: "update_avatar", file_id: "f_123456789012" }],
    [
      "manage_cloud",
      { action: "upload", file_id: "f_123456789012", confirm_upload: false },
    ],
    [
      "manage_playlist",
      {
        action: "update_cover",
        playlist_id: "1",
        file_id: "f_123456789012",
        privacy: "private",
      },
    ],
  ] as const)
    expect(schema(tool).safeParse(args).success).toBe(false);
  const create = { action: "create", name: "demo", privacy: "public" };
  expect(schema("manage_playlist").safeParse(create).success).toBe(false);
  expect(
    schema("manage_playlist").safeParse({ ...create, confirm_public: true })
      .success,
  ).toBe(true);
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
    if (endpoint === "removePlaylist") return { code: 200 };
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
            ? [...values.reverse(), ...ids]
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
    readBytes: vi.fn(),
    sessionStatus: "active",
    now: Date.now,
    signal: new AbortController().signal,
    anon: { request },
    publicCache: musicCache(DB, { lane: "anon", binding_epoch: 0 }),
    user: {
      id: "3",
      checkBinding: vi.fn(),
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
    DB,
    db,
    request,
    set: (values: string[]) => {
      ids = values;
    },
    writes: () => request.mock.calls.filter(([k]) => k === "editTracks").length,
  };
}
it("keeps metadata on truncated playlists while tracks and edits require complete membership", async () => {
  const { ctx, db } = setup();
  const request = vi.fn(async () => ({
    code: 200,
    playlist: {
      id: 7,
      userId: 3,
      name: "合成歌单",
      trackCount: 2,
      trackIds: [{ id: 1 }],
    },
  }));
  ctx.anon = { request };
  ctx.user!.api = { request };
  try {
    for (const personal of [false, true]) {
      const args = { playlist_id: "7", private: personal };
      expect(
        await handlers.get_playlist({ ...args, view: "detail" }, ctx),
      ).toMatchObject({ items: [{ id: "7", name: "合成歌单" }] });
      await expect(
        handlers.get_playlist({ ...args, view: "tracks" }, ctx),
      ).rejects.toThrow("INCOMPLETE_PLAYLIST");
    }
    await expect(
      handlers.update_playlist_tracks(
        { action: "add", playlist_id: "7", track_ids: ["2"] },
        ctx,
      ),
    ).rejects.toThrow("INCOMPLETE_PLAYLIST");
    expect(await ctx.user!.snapshots.pending("7")).toBeFalsy();
  } finally {
    db.close();
  }
});
it("reads the synthetic public and private playlists through protocol and handlers without shifting missing tracks", async () => {
  const { ctx, db } = setup();
  const protocol = createProtocol(
    {
      async send({ endpoint }) {
        if (endpoint === "register")
          return { data: { code: 200 }, cookies: ["MUSIC_A=fixture"] };
        const rows = decode(
          readFileSync(`tests/fixtures/netease/${endpoint}.json`),
          true,
        ) as unknown[];
        return { data: rows[0], cookies: [] };
      },
    },
    { deviceId: "fixture", sDeviceId: "fixture" },
  );
  ctx.anon = protocol.anon;
  ctx.user!.api = protocol.user({ MUSIC_U: "fixture" }, async () => {});
  const args = { view: "tracks", playlist_id: "7" } as const;
  const id = "9007199254740993";
  try {
    expect(await handlers.get_playlist(args, ctx)).toMatchObject({
      lane: "anon",
      items: [
        { id, name: "合成音符甲" },
        { id: "1", name: "" },
      ],
    });
    expect(
      await handlers.get_playlist({ ...args, private: true }, ctx),
    ).toMatchObject({ lane: "user", items: [{ id }] });
    expect(
      await handlers.get_playlist(
        { ...args, view: "intelligence", track_id: id },
        ctx,
      ),
    ).toMatchObject({ lane: "user", items: [{ id, recommended: true }] });
  } finally {
    db.close();
  }
});
it("tracks public and private playlist semantics and legal empty intelligence", async () => {
  const { ctx, db } = setup();
  const t = new Telemetry();
  const protocol = createProtocol(
    {
      async send({ endpoint }) {
        if (endpoint === "register")
          return { data: { code: 200 }, cookies: ["MUSIC_A=fixture"] };
        return {
          data:
            endpoint === "intelligence"
              ? { code: "200", data: [] }
              : { code: 200, playlist: { id: 8, trackCount: 0, trackIds: [] } },
          cookies: [],
        };
      },
    },
    { deviceId: "drift-playlist", sDeviceId: "drift-playlist" },
    t.observe,
  );
  ctx.anon = protocol.anon;
  ctx.user!.api = protocol.user({ MUSIC_U: "fixture" }, async () => {});
  try {
    for (const personal of [false, true])
      await expect(
        handlers.get_playlist(
          { playlist_id: "7", private: personal, view: "tracks" },
          ctx,
        ),
      ).rejects.toThrow("INVALID_RESPONSE");
    await handlers.get_playlist(
      { playlist_id: "7", view: "intelligence", track_id: "1" },
      ctx,
    );
    expect(t.details.drift).toEqual([
      { endpoint: "playlist", outcome: "semantic" },
      { endpoint: "privatePlaylist", outcome: "semantic" },
      { endpoint: "intelligence", outcome: "empty" },
    ]);
  } finally {
    db.close();
  }
});
it("classifies transport, decoding, refusal, shape, semantics and empty without upstream values", async () => {
  const { ctx, db } = setup();
  const marker = "Cookie: MUSIC_U=sentinel Bearer sentinel";
  const telemetry = new Telemetry();
  const queue = [
    new Error(marker),
    new MusicError("INVALID_RESPONSE"),
    { code: 250, message: marker },
    { code: 200, songs: [{ [marker]: marker }] },
    { code: 200, songs: [{ id: 2 }] },
    { code: 200, songs: [] },
  ];
  ctx.anon = createProtocol(
    {
      async send({ endpoint }) {
        if (endpoint === "register")
          return { data: { code: 200 }, cookies: ["MUSIC_A=fixture"] };
        const data = queue.shift();
        if (data instanceof Error) throw data;
        return { data, cookies: [] };
      },
    },
    { deviceId: "drift", sDeviceId: "drift" },
    telemetry.observe,
  ).anon;
  try {
    for (let i = 0; i < 5; i++)
      await expect(trackDetails(ctx, ["1"])).rejects.toThrow();
    expect(await trackDetails(ctx, ["1"])).toEqual([]);
    expect(telemetry.details.drift).toEqual(
      ["transport", "decode", "rejected", "shape", "semantic", "empty"].map(
        (outcome) => ({ endpoint: "tracks", outcome }),
      ),
    );
    observe(telemetry.observe, marker, "shape");
    for (const id of observedEndpoints) {
      observe(telemetry.observe, id, "empty");
      observe(telemetry.observe, id, "shape");
    }
    expect(telemetry.details.drift).toHaveLength(12);
    expect(JSON.stringify(telemetry.details)).not.toMatch(
      /sentinel|Cookie|Bearer|MUSIC_U/,
    );
  } finally {
    db.close();
  }
});
it("keeps daily playlist cards identical on a D1 hit and ignores old entries", async () => {
  const { ctx, db } = setup();
  const request = vi.fn(async () => ({
    recommend: [
      {
        id: 1,
        name: "mix",
        trackCount: 7,
        playCount: 123,
        creator: { userId: 2, nickname: "creator" },
        picUrl: "https://example.org/art",
        copywriter: "daily",
      },
    ],
  }));
  ctx.user!.api = { request };
  const read = () =>
    handlers.get_recommendations({ mode: "daily_playlists" }, ctx);
  try {
    const first = await read(),
      second = await read();
    expect(second.items).toEqual(first.items);
    expect(second.freshness.cached).toBe(true);
    expect(second.items[0]).toMatchObject({
      track_count: 7,
      play_count: 123,
      creator_name: "creator",
      copywriter: "daily",
      cover_url: "https://example.org/art",
    });
    db.exec(
      "UPDATE netease_cache SET params=substr(params,-10),value_json='[]'",
    );
    expect((await read()).items).toEqual(first.items);
    expect(request).toHaveBeenCalledTimes(2);
  } finally {
    db.close();
  }
});
it("normalizes track metadata and keeps only compact origin and privilege fields", () => {
  const base = { id: "6", name: "demo" };
  expect(card({ ...base, originSongSimpleData: null })).toStrictEqual(base);
  expect(
    card({
      ...base,
      no: 0,
      cd: "1",
      pop: 0,
      fee: null,
      originSongSimpleData: {
        songId: 7,
        name: "original",
        artists: [{}],
        albumMeta: { id: 2 },
      },
      privilege: {
        fee: 8,
        payed: 1,
        cs: true,
        fl: 320000,
        freeTrialPrivilege: { listenType: 1 },
      },
    }),
  ).toEqual({
    ...base,
    no: 0,
    cd: 1,
    pop: 0,
    fee: 8,
    origin_song_id: "7",
    origin_song_name: "original",
    privileges: { payed: 1, cs: true, fl: 320000, listen_type: 1 },
  });
  for (const cd of ["", "00", "1A", "1.2", "9007199254740992", 1, null]) {
    expect(
      card({
        ...base,
        cd,
        no: -1,
        pop: 101,
        originSongSimpleData: { songId: 0, name: {} },
        privilege: {
          fee: 0,
          payed: false,
          cs: 1,
          fl: -1,
          freeTrialPrivilege: { listenType: "1" },
        },
      }),
    ).toEqual({ ...base, fee: 0, privileges: {} });
  }
});
it("joins privileges by id, filters albums and retains the complete detail card", async () => {
  const { ctx, db } = setup();
  const track = {
    id: 6,
    name: "demo",
    fee: 1,
    ar: [{ id: 9, name: "artist" }],
    al: { id: 2, name: "record", picUrl: "https://example.org/art" },
    mv: 8,
    alia: ["alias"],
    originCoverType: 2,
    no: 27,
    cd: "01",
    pop: 100,
    publishTime: 100,
  };
  const request = vi.fn(async (key: string) =>
    key === "tracks"
      ? {
          songs: [track],
          privileges: [
            { id: 7, pl: 100 },
            {
              id: 6,
              st: -100,
              pl: 0,
              maxBrLevel: "hires",
              dl: 0,
              downloadMaxBrLevel: "standard",
              fee: 8,
              payed: 0,
              cs: false,
              fl: 0,
              freeTrialPrivilege: { cannotListenReason: 1, listenType: 0 },
            },
          ],
        }
      : { playlist: { id: 1, trackIds: [{ id: 6 }], trackCount: 1 } },
  );
  ctx.anon = { request };
  try {
    db.exec(
      "INSERT INTO netease_cache VALUES('anon',0,'6','detail','3:','[{\"id\":\"6\",\"name\":\"old\"}]','old',1,9999999999999)",
    );
    const args = { view: "detail", track_ids: ["6"] } as const;
    const read = () =>
      handlers.get_track({ ...args, track_ids: [...args.track_ids] }, ctx);
    const first = await read();
    expect(first.items?.[0]).toMatchObject({
      id: "6",
      fee: 1,
      album_id: "2",
      artist_ids: ["9"],
      mv_id: "8",
      alias: ["alias"],
      origin_cover_type: 2,
      no: 27,
      cd: 1,
      pop: 100,
      publish_time_ms: 100,
      privileges: {
        playable: false,
        max_quality: "hires",
        download_bitrate: 0,
        download_quality: "standard",
        payed: 0,
        cs: false,
        fl: 0,
        listen_type: 0,
        cannot_listen_reason: 1,
      },
    });
    expect((await read()).items).toEqual(first.items);
    expect(
      (
        await handlers.get_playlist(
          { playlist_id: "1", view: "filter_tracks", query: "RECORD" },
          ctx,
        )
      ).items[0]?.id,
    ).toBe("6");
    expect(request).toHaveBeenCalledTimes(2);
    expect(
      await handlers.get_playlist(
        { playlist_id: "1", view: "filter_tracks", query: "ALIAS" },
        ctx,
      ),
    ).toMatchObject({ items: [{ id: "6" }], total_count: 1 });
  } finally {
    db.close();
  }
});
it("forwards only the selected discovery and catalog filters and returns nested style IDs", async () => {
  const { ctx, db } = setup();
  const request = vi.fn(
    async (key: string) =>
      ({
        styles: {
          data: {
            tags: [
              {
                tagId: 1,
                tagName: "parent",
                childrenTags: [{ tagId: 2, tagName: "child" }],
              },
            ],
          },
        },
        artists: { artists: [], total: 0 },
        playlists: { playlists: [] },
        newAlbums: { albums: [] },
        newSongs: { data: [] },
        mvs: { data: [] },
        artistSongs: { songs: [], total: 20 },
        programs: { programs: [], count: 12 },
        mvPlayback: { data: { id: 1, code: 404, r: 480 } },
        cloudCheck: { songId: 1, needUpload: false },
        nosAlloc: { result: { resourceId: 2 } },
        cloudInfo: { songId: 3 },
        cloudPublish: {},
      })[key],
  );
  ctx.anon = { request };
  ctx.user!.api = { request };
  try {
    const discover = async (args: object) =>
      handlers.discover_music(
        schema("discover_music").parse(args) as never,
        ctx,
      );
    expect(await discover({ mode: "styles" })).toMatchObject({
      items: [{ id: "1", children: [{ id: "2", name: "child" }] }],
      total_count: 1,
    });
    for (const [args, key, body] of [
      [{ mode: "new_songs", area: "KR" }, "newSongs", { areaId: 16 }],
      [{ mode: "new_albums", area: "ZH" }, "newAlbums", { area: "ZH" }],
      [
        { mode: "artists", area: "JP", type: "female", initial: "a" },
        "artists",
        { area: 8, type: 2, initial: 65 },
      ],
      [{ mode: "playlists", order: "new" }, "playlists", { order: "new" }],
      [
        { mode: "mvs", mv_area: "内地", mv_type: "现场版", mv_order: "最新" },
        "mvs",
        {
          tags: JSON.stringify({ 地区: "内地", 类型: "现场版", 排序: "最新" }),
        },
      ],
    ] as const) {
      await discover(args);
      expect(request).toHaveBeenLastCalledWith(
        key,
        expect.objectContaining(body),
        ctx.signal,
      );
    }
    expect(
      schema("discover_music").safeParse({ mode: "styles", area: "JP" })
        .success,
    ).toBe(false);
    for (const [view, filter, count] of [
      ["artist_songs", { order: "time" }, 20],
      ["podcast_programs", { asc: true }, 12],
      ["mv_playback_url", { r: 480 }, null],
    ] as const) {
      const result = await handlers.get_catalog_entity(
        schema("get_catalog_entity").parse({
          view,
          id: "1",
          ...filter,
        }) as never,
        ctx,
      );
      expect(request).toHaveBeenLastCalledWith(
        expect.any(String),
        expect.objectContaining(filter),
        ctx.signal,
      );
      if (count !== null) expect(result.total_count).toBe(count);
    }
    vi.mocked(ctx.readBytes).mockResolvedValue({
      bytes: new Uint8Array([255, 251, 144, 0]),
      file: { name: "demo.mp3", mime_type: "audio/mpeg" },
    } as Awaited<ReturnType<typeof ctx.readBytes>>);
    const metadata = { song: "track", artist: "artist", album: "album" };
    const upload = {
      action: "upload",
      file_id: "f_123456789012",
      confirm_upload: true,
      ...metadata,
    };
    await handlers.manage_cloud(
      schema("manage_cloud").parse(upload) as never,
      ctx,
    );
    expect(request).toHaveBeenCalledWith(
      "cloudInfo",
      expect.objectContaining(metadata),
      ctx.signal,
    );
    expect(
      schema("manage_cloud").safeParse({
        action: "match",
        song_id: "1",
        adjust_song_id: "2",
        artist: "artist",
      }).success,
    ).toBe(false);
  } finally {
    db.close();
  }
});
it("projects observed read shapes with scoped permissions and compact pages", async () => {
  const { ctx, db } = setup();
  const artist = { id: 1, name: "artist" },
    song = { id: 2, name: "track", ar: [artist] },
    profile = {
      userId: 3,
      nickname: "name",
      followeds: 12,
      signature: "intro",
      avatarUrl: "private-marker",
    };
  const mix = {
    id: 4,
    name: "mix",
    privacy: 10,
    userId: 3,
    trackCount: 10,
    playCount: 4,
    subscribedCount: 3,
    commentCount: 2,
    shareCount: 1,
    creator: profile,
    updateTime: 20,
    tags: ["jazz"],
    specialType: 5,
  };
  const data: Record<string, object> = {
    library: { playlist: [mix, { id: 5, userId: 6 }] },
    publicPlaylists: { playlist: [{ ...mix, privacy: 0 }] },
    myProfile: {
      profile: { ...profile, peopleCanSeeMyPlayRecord: false },
      level: 6,
      createDays: 500,
      listenSongs: 21,
    },
    recentTracks: {
      data: { list: [{ data: song, playTime: 123 }], total: 123 },
    },
    publicUser: { profile, level: 6 },
    level: { data: { nowPlayCount: 20, nextPlayCount: 30, progress: 0.6 } },
    subcount: { artistCount: 9, createDjRadioCount: 2 },
    vip: {
      data: {
        associator: { expireTime: 123 },
        redplus: { expireTime: 456 },
        musicPackage: { expireTime: 789 },
        redVipLevel: 2,
      },
    },
    followers: { followeds: [profile], more: false, total: 12 },
    cloud: {
      size: 200,
      maxSize: 500,
      count: 1,
      data: [
        {
          songId: 6,
          songName: "cloud",
          simpleSong: song,
          fileName: "test.mp3",
          fileSize: 20,
          bitrate: 128,
          addTime: 123,
          matchType: "match",
        },
      ],
    },
    dailyTracks: {
      data: {
        dailySongs: [song],
        recommendReasons: [{ songId: 2, reason: "demo" }],
      },
    },
    history: {
      allData: [
        { song, playCount: 8, score: 99 },
        {
          song: { ...song, id: 3, ar: [{ id: 4, name: "artist" }] },
          playCount: 2,
        },
      ],
    },
    intelligence: { data: [{ songInfo: song, recommended: false }] },
    mv: {
      subed: false,
      data: { id: 8, artistName: "artist", playCount: 9, brs: [{ br: 720 }] },
    },
    mvPlayback: { data: { id: 8, code: 404, url: null, r: 720 } },
    album: {
      album: { id: 9, artist, size: 4, type: "EP", company: "test" },
      songs: [],
    },
    episode: {
      program: {
        liked: true,
        id: 10,
        dj: profile,
        mainSong: { id: 2, duration: 455 },
        listenerCount: 9,
      },
    },
    podcast: {
      data: {
        id: 9,
        programCount: 4,
        subed: true,
        dj: profile,
        category: "talk",
        categoryId: 2,
        lastProgramName: "ep1",
        lastProgramCreateTime: 1700000000000,
        newProgramCount: 1,
        finished: false,
        subCount: 6,
      },
    },
    suggestions: { result: { songs: [song], artists: [artist] } },
    hotDetail: { data: { itemList: [{ searchWord: "demo", score: 12 }] } },
    search: {
      result: {
        songCount: 51,
        songs: [{ ...song, lyrics: ["x".repeat(58) + "<em>demo</em>"] }],
      },
    },
    relations: { data: { blocks: [{ rnData: { simSongs: [song] } }] } },
    charts: {
      list: range(30).map((id) => ({
        ...mix,
        id,
        description: "曲".repeat(200),
        tracks: [{ first: "preview", second: "artist" }],
        updateFrequency: "daily",
      })),
    },
    lyrics: {
      lrc: { lyric: "词".repeat(7500) },
      yrc: { lyric: "a".repeat(9000) },
      pureMusic: false,
      lyricUser: { nickname: "test" },
      transUser: { nickname: "translator" },
    },
    playback_url: {
      data: [
        {
          id: 2,
          br: 128000,
          time: 30000,
          type: "mp3",
          freeTrialPrivilege: { cannotListenReason: 1 },
        },
      ],
    },
    comments: {
      data: {
        comments: range(30).map((commentId) => ({
          commentId,
          content: "字".repeat(1000),
          user: profile,
          ipLocation: "private-marker",
          showFloorComment: { replyCount: 2 },
          beReplied: [
            { user: profile, content: "quoted", beRepliedCommentId: 99 },
          ],
        })),
        totalCount: 100,
        hasMore: true,
        cursor: "10",
      },
    },
    events: {
      event: [
        {
          id: 1,
          json: JSON.stringify({ song }),
          info: { likedCount: 3, commentCount: 4, shareCount: 5 },
        },
      ],
    },
    msgPrivateHistory: {
      msgs: [
        {
          id: 1,
          msg: JSON.stringify({
            album: {
              id: 7,
              name: "record",
              avatarUrl: "private-marker",
              encryptUserId: "private-marker",
            },
          }),
        },
      ],
    },
  };
  const request = vi.fn(async (k: string, _args: Input) => data[k]);
  ctx.anon = { request };
  ctx.user!.api = { request };
  const run = async (name: keyof typeof handlers, args: object) => {
    const def = tools.find((t) => t.name === name)!;
    const value = await handlers[name](
      def.inputSchemaObj.parse(args) as never,
      ctx,
    );
    const result = def.output.parse(value);
    const json = JSON.stringify(result);
    expect(json).not.toContain("private-marker");
    expect(Buffer.byteLength(json)).toBeLessThan(18000);
    return result;
  };
  try {
    const cases = [
      [
        "get_account_status",
        { include_profile: true },
        {
          created_playlist_count: 1,
          subscribed_playlist_count: 1,
          level: 6,
          vip_expires_at: 123,
          subscriptions: { artists: 9, created_podcasts: 2 },
          svip_expires_at: 456,
          music_package_expires_at: 789,
          level_progress: { progress: 0.6 },
          public_play_record: false,
        },
      ],
      [
        "list_library",
        { view: "cloud" },
        {
          used_bytes: 200,
          max_bytes: 500,
          total_count: 1,
          items: [
            { id: "6", matched_song_id: "2", file_size: 20, upload_time: 123 },
          ],
        },
      ],
      [
        "list_library",
        { view: "followers" },
        { total_count: 12, items: [{ id: "3", followers: 12 }] },
      ],
      [
        "list_library",
        { view: "playlists" },
        {
          items: [
            {
              privacy: "private",
              subscribed: false,
              creator_name: "name",
              comment_count: 2,
              tags: ["jazz"],
            },
            { subscribed: true },
          ],
        },
      ],
      [
        "get_recommendations",
        { mode: "daily_tracks" },
        { items: [{ recommend_reason: "demo" }] },
      ],
      [
        "get_listening_history",
        { view: "recent_tracks" },
        { total_count: 123, items: [{ id: "2", played_at: 123 }] },
      ],
      [
        "get_listening_history",
        { view: "profile" },
        {
          scope: "top_all",
          total_plays: 10,
          artists: [
            { artist_id: "1", plays: 8 },
            { artist_id: "4", plays: 2 },
          ],
        },
      ],
      [
        "get_listening_history",
        { view: "top_all" },
        { items: [{ score: 99 }, { play_count: 2 }] },
      ],
      [
        "get_playlist",
        { view: "intelligence", playlist_id: "4", track_id: "2" },
        { items: [{ recommended: false }] },
      ],
      [
        "get_catalog_entity",
        { view: "mv", id: "8" },
        {
          entity: {
            subscribed: false,
            artists: ["artist"],
            resolutions: [720],
          },
        },
      ],
      [
        "get_catalog_entity",
        { view: "mv_playback_url", id: "8" },
        { playback: { url: null, resolution: 720, code: 404 } },
      ],
      [
        "get_catalog_entity",
        { view: "album", id: "9" },
        {
          entity: {
            artists: ["artist"],
            track_count: 4,
            company: "test",
            album_type: "EP",
          },
        },
      ],
      [
        "get_catalog_entity",
        { view: "podcast_episode", id: "10" },
        { entity: { main_song_id: "2", play_count: 9, liked: true } },
      ],
      [
        "get_catalog_entity",
        { view: "podcast", id: "9" },
        {
          entity: {
            subscribed: true,
            program_count: 4,
            creator_name: "name",
            category: "talk",
            category_id: "2",
            last_program_name: "ep1",
            last_program_at: 1700000000000,
            new_program_count: 1,
            finished: false,
          },
        },
      ],
      [
        "search_music",
        { mode: "suggest_entities", query: "test" },
        { items: [{ resource_type: "track" }, { resource_type: "artist" }] },
      ],
      [
        "search_music",
        { mode: "hot_detail" },
        { hot_details: [{ keyword: "demo", score: 12 }] },
      ],
      [
        "search_music",
        { mode: "lyrics", query: "demo" },
        { total_count: 51, items: [{ lyric_match: "x".repeat(58) + "de" }] },
      ],
      [
        "get_track",
        { view: "relations", track_id: "2" },
        { relations: [{ id: "2", type: "similar" }] },
      ],
      [
        "get_track",
        { view: "playback_url", track_ids: ["2"] },
        {
          playback: [
            { br: 128000, time: 30000, type: "mp3", cannot_listen_reason: 1 },
          ],
        },
      ],
      [
        "list_messages",
        { view: "events" },
        {
          items: [
            {
              resource: { type: "song", id: "2" },
              liked_count: 3,
              share_count: 5,
            },
          ],
        },
      ],
      [
        "list_messages",
        { view: "private_history", uid: "5" },
        { items: [{ resource: { type: "album", name: "record", id: "7" } }] },
      ],
    ] as const;
    for (const [name, args, expected] of cases)
      expect(await run(name, args)).toMatchObject(expected);
    const lyrics = { view: "lyrics", track_id: "2", include_yrc: true };
    const full = await run("get_track", lyrics);
    expect(full).toMatchObject({
      truncated: true,
      lyrics: { lyric_user: "test", trans_user: "translator", nolyric: false },
    });
    if ("lyrics" in full) expect(full.lyrics?.lrc.length).toBeGreaterThan(2000);
    expect(await run("get_track", lyrics)).toMatchObject({
      freshness: { cached: true },
      truncated: true,
    });
    const comments = {
      view: "comments",
      resource_type: "track",
      id: "2",
      limit: 30,
      sort: "hot",
    };
    const page = await run("list_comments", comments);
    expect(request.mock.calls.at(-1)?.[1].sortType).toBe(2);
    expect(page).toMatchObject({
      total_count: 100,
      items: expect.arrayContaining([
        expect.objectContaining({
          author_id: "3",
          reply_count: 2,
          be_replied: { id: "99", author: "name", content: "quoted" },
        }),
      ]),
    });
    if ("next_cursor" in page)
      await expect(
        run("list_comments", {
          ...comments,
          cursor: page.next_cursor,
          sort: "recommended",
        }),
      ).rejects.toThrow();
    const recommended = { ...comments, sort: "recommended" };
    data.comments = {
      data: {
        sortType: 2,
        comments: [{ commentId: 1 }],
        hasMore: true,
        cursor: "more",
      },
    };
    const fallback = await run("list_comments", recommended);
    expect(fallback).toMatchObject({ actual_sort: "hot" });
    expect(request.mock.calls.at(-1)?.[1].sortType).toBe(1);
    if ("next_cursor" in fallback)
      await run("list_comments", {
        ...recommended,
        cursor: fallback.next_cursor,
      });
    expect(request.mock.calls.at(-1)?.[1].sortType).toBe(2);
    const charts = await handlers.discover_music(
      { mode: "charts", limit: 30 },
      ctx,
    );
    expect(charts.items[0]?.preview).toEqual(["preview · artist"]);
    expect(charts.next_offset).toBe(charts.items.length);
    expect(Buffer.byteLength(JSON.stringify(charts))).toBeLessThan(16000);
    expect(
      (
        await handlers.discover_music(
          { mode: "charts", offset: charts.next_offset! },
          ctx,
        )
      ).items[0]?.id,
    ).toBe(String(charts.items.length + 1));
    ctx.user = null;
    expect(
      await run("get_catalog_entity", { view: "user", id: "3" }),
    ).toMatchObject({ entity: { followers: 12 } });
    expect(
      await run("list_library", { view: "playlists", uid: "3" }),
    ).toMatchObject({ lane: "anon" });
  } finally {
    db.close();
  }
});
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
it("confirms reverse head insertion, then discards only deleted playlist snapshots in the current epoch", async () => {
  const { ctx, DB, db, set, request } = setup();
  try {
    set(["9"]);
    const store = ctx.user!.snapshots;
    const add = (track_ids: string[]) =>
      handlers.update_playlist_tracks(
        { action: "add", playlist_id: "7", track_ids },
        ctx,
      );
    const one = await add(["1"]);
    const many = await add(["2", "1", "3", "4"]);
    expect(many).toMatchObject({
      added_count: 3,
      removed_count: 0,
      skipped_ids: ["1"],
    });
    expect(request).toHaveBeenCalledWith(
      "editTracks",
      expect.objectContaining({ trackIds: '["2","3","4"]' }),
      expect.any(AbortSignal),
    );
    expect((await store.list()).map((x) => x.snapshot_id)).toEqual([
      many.snapshot_id,
      one.snapshot_id,
    ]);
    expect(
      (await store.undo("7", many.snapshot_id, ["4", "3", "2", "1", "9"]))
        .target,
    ).toEqual(["1", "9"]);
    await expect(
      store.undo("7", many.snapshot_id, ["2", "3", "4", "1", "9"]),
    ).rejects.toThrow("SNAPSHOT_CONFLICT");
    const other = snapshotStore(DB, 2);
    await other.prepare("7", "add", [], ["1"]);
    await store.prepare("8", "add", [], ["1"]);
    await store.prepare("7", "add", [], ["1"]);
    await handlers.manage_playlist(
      { action: "delete", playlist_id: "7", confirm_delete: true },
      ctx,
    );
    expect(await store.list()).toEqual([]);
    expect(await store.pending("7")).toBeNull();
    expect(await store.pending("8")).toBeTruthy();
    expect(await other.pending("7")).toBeTruthy();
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
        track_ids: [...track_ids, "101"],
        confirm_bulk: n > 20,
      });
      expect(removed).toMatchObject({
        removed_count: n,
        added_count: 0,
        skipped_ids: ["101"],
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
it("requests chronological comments with the returned timestamp and increasing page number", async () => {
  const { ctx, db } = setup();
  const request = vi.fn(async (_key: string, a: Input) => {
    const page =
      a.pageNo === 2 && a.cursor === "500" && a.sortType === 3 ? 2 : 1;
    return {
      data: {
        comments: [{ commentId: page, time: 500 / page }],
        cursor: String(500 / page),
        hasMore: page === 1,
      },
    };
  });
  ctx.anon = { request };
  try {
    const args = {
      view: "comments",
      resource_type: "track",
      id: "6",
      limit: 1,
    } as const;
    const first = await handlers.list_comments(args, ctx);
    expect(request.mock.calls[0]?.[1]).toMatchObject({
      cursor: "0",
      sortType: 3,
      pageNo: 1,
      pageSize: 1,
    });
    const second = await handlers.list_comments(
      { ...args, cursor: first.next_cursor! },
      ctx,
    );
    expect(second.items[0]?.id).toBe("2");
    expect(second.next_cursor).toBeNull();
  } finally {
    db.close();
  }
});
it("uses the upstream catalog shapes, verifies artist identity and filters covers by original song", async () => {
  const { ctx, db } = setup();
  const song = { id: 6, name: "sample", al: { id: 5, name: "record" } };
  const data: Record<string, object> = {
    artist: { artist: { id: 3684, name: "林俊杰" } },
    artistAlbums: { hotAlbums: [song], more: false },
    wiki: {
      data: {
        blocks: [
          {
            code: "SONG_PLAY_ABOUT_SONG_BASIC",
            creatives: [
              {
                uiElement: { mainTitle: { title: "曲风" } },
                resources: [{ uiElement: { mainTitle: { title: "流行" } } }],
              },
            ],
          },
        ],
      },
    },
    similar: { songs: [song] },
    tracks: { songs: [song] },
    search: {
      result: {
        albums: [song],
        albumCount: 1,
        songs: [
          song,
          {
            id: 7,
            name: "sample",
            originCoverType: 2,
            originSongSimpleData: { songId: 6 },
          },
          {
            id: 8,
            name: "sample",
            originCoverType: 2,
            originSongSimpleData: { songId: 9 },
          },
        ],
      },
    },
    styleSongs: { data: { songs: [song], page: { more: false, total: 1 } } },
    podcasts: { djRadios: [song], hasMore: false },
    recentPodcasts: { data: { list: [{ data: song, playTime: 123 }] } },
    intelligence: { data: [{ songInfo: song }] },
    hot: { result: { hots: [{ first: "a" }, { first: "b" }] } },
    suggest: { result: { allMatch: [{ keyword: "a" }, { keyword: "b" }] } },
    lyrics: {
      lrc: { lyric: '{"t":0,"c":[]}\n[00:00]' },
      yrc: { lyric: "timed" },
      klyric: { lyric: "karaoke" },
      ytlrc: { lyric: "translated" },
      yromalrc: { lyric: "romanized" },
    },
  };
  const request = vi.fn(async (key: string, _args: Input) => data[key]);
  ctx.anon = { request };
  ctx.user!.api = { request };
  try {
    expect(
      (await handlers.get_catalog_entity({ view: "artist", id: "3684" }, ctx))
        .entity?.id,
    ).toBe("3684");
    await expect(
      handlers.get_catalog_entity({ view: "artist", id: "11127" }, ctx),
    ).rejects.toThrow("INVALID_RESPONSE");
    expect(
      (
        await handlers.get_catalog_entity(
          { view: "artist_albums", id: "3684" },
          ctx,
        )
      ).items,
    ).toHaveLength(1);
    expect(request).toHaveBeenCalledWith(
      "artistAlbums",
      { id: "3684", limit: 20, offset: 0, total: true },
      ctx.signal,
    );
    const track = (view: "wiki" | "similar" | "covers") =>
      handlers.get_track({ view, track_id: "6" }, ctx);
    expect((await track("wiki")).summary).toContain("曲风：流行");
    expect((await track("similar")).items).toHaveLength(1);
    expect(request).toHaveBeenCalledWith(
      "similar",
      { songid: "6", limit: 20, offset: 0 },
      ctx.signal,
    );
    const covers = await track("covers");
    expect(covers.items?.map((x) => x.id)).toEqual(["7"]);
    expect(covers.original).toMatchObject({ album: "record", album_id: "5" });
    expect(
      await handlers.discover_music(
        { mode: "style_songs", style_id: "1000", limit: 1, offset: 2 },
        ctx,
      ),
    ).toMatchObject({ items: [{ id: "6" }], next_offset: null });
    expect(request).toHaveBeenCalledWith(
      "styleSongs",
      { tagId: "1000", size: 1, cursor: 2, sort: 0 },
      ctx.signal,
    );
    expect(
      (await handlers.discover_music({ mode: "podcasts" }, ctx)).items,
    ).toHaveLength(1);
    expect(
      (await handlers.get_listening_history({ view: "recent_podcasts" }, ctx))
        .items[0]?.played_at,
    ).toBe(123);
    expect(
      (await handlers.search_music({ mode: "albums", query: "a" }, ctx)).items,
    ).toHaveLength(1);
    expect(request).toHaveBeenCalledWith(
      "search",
      expect.objectContaining({ type: 10, total: true }),
      ctx.signal,
    );
    for (const mode of ["hot", "suggest"] as const) {
      const args = {
        mode,
        limit: 1,
        ...(mode === "suggest" ? { query: "a" } : {}),
      };
      expect(schema("search_music").safeParse(args).success).toBe(true);
      expect(
        schema("search_music").safeParse({ ...args, offset: 1 }).success,
      ).toBe(false);
      expect((await handlers.search_music(args, ctx)).keywords).toEqual(["a"]);
    }
    const args = {
      view: "intelligence",
      private: true,
      playlist_id: "7",
      track_id: "6",
    } as const;
    expect(schema("get_playlist").safeParse(args).success).toBe(true);
    expect(await handlers.get_playlist(args, ctx)).toMatchObject({
      lane: "user",
      items: [{ id: "6" }],
    });
    expect(request).toHaveBeenCalledWith(
      "intelligence",
      {
        songId: "6",
        playlistId: "7",
        startMusicId: "6",
        count: 20,
        type: "fromPlayOne",
      },
      ctx.signal,
    );
    expect(
      (
        await handlers.get_track(
          { view: "lyrics", track_id: "6", include_yrc: true },
          ctx,
        )
      ).lyrics,
    ).toMatchObject({
      lrc: expect.stringContaining('"t":0'),
      yrc: "timed",
      klyric: "karaoke",
      ytlrc: "translated",
      yromalrc: "romanized",
    });
    expect(request).toHaveBeenCalledWith(
      "lyrics",
      expect.objectContaining({ yv: 0, lv: 0, tv: 0, rv: 0, cp: false }),
      ctx.signal,
    );
  } finally {
    db.close();
  }
});
it("reads mixed intelligence rows in order and rejects malformed lists", async () => {
  const { ctx, db } = setup();
  const read = (data: unknown) => {
    ctx.user!.api = { request: async () => ({ code: 200, data }) };
    return handlers.get_playlist(
      { view: "intelligence", playlist_id: "7", track_id: "6" },
      ctx,
    );
  };
  try {
    const list = [
      { songInfo: null },
      { songInfo: { id: 6, ar: [{ name: "a" }], al: { name: "b" }, dt: 1 } },
      { songId: 7, songInfo: null },
      { id: 8, artists: [{ name: "c" }], album: { name: "d" }, duration: 2 },
    ];
    for (const data of [list, { list }, { songs: list }]) {
      expect(await read(data)).toMatchObject({
        lane: "user",
        items: [
          { id: "6", artists: ["a"], album: "b", duration_ms: 1 },
          { id: "7" },
          { id: "8", artists: ["c"], album: "d", duration_ms: 2 },
        ],
        next_offset: null,
      });
    }
    expect((await read([])).items).toEqual([]);
    await expect(read({})).rejects.toThrow();
    await expect(read([{ songInfo: { id: "bad" } }])).rejects.toThrow();
  } finally {
    db.close();
  }
});
it("creates private playlists and invalidates only the owner's liked playlist", async () => {
  const { ctx, db } = setup();
  try {
    const request = vi.fn(async (key: string) =>
      key === "library"
        ? {
            playlist: [
              { specialType: 5, userId: 8, id: 10 },
              { specialType: 5, creator: { userId: 3 }, id: 11 },
            ],
          }
        : { id: 7 },
    );
    ctx.user!.api = { request };
    const other = await ctx.publicCache.lookup("playlist:10", "tracks", "");
    if (!other.hit) await other.fill([{ id: "1" }]);
    const owner = await ctx.publicCache.lookup("playlist:11", "tracks", "");
    if (!owner.hit) await owner.fill([{ id: "1" }]);
    await handlers.update_library({ action: "like_track", id: "1" }, ctx);
    expect(
      (await ctx.publicCache.lookup("playlist:11", "tracks", "")).hit,
    ).toBe(false);
    expect(
      (await ctx.publicCache.lookup("playlist:10", "tracks", "")).hit,
    ).toBe(true);
    for (const privacy of ["private", "public", undefined] as const) {
      await handlers.manage_playlist(
        {
          action: "create",
          name: "sample",
          privacy,
          ...(privacy === "public" ? { confirm_public: true } : {}),
        },
        ctx,
      );
      expect(request).toHaveBeenLastCalledWith(
        "create",
        {
          name: "sample",
          type: "NORMAL",
          privacy: privacy === "public" ? 0 : 10,
        },
        expect.any(AbortSignal),
      );
    }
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
    artist: { artist: track },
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
it("distinguishes incomplete reads, rejected guest requests and timeouts without leaking upstream messages", async () => {
  const { DB, db } = fixture();
  db.exec(migrations("NETEASE_DB").join("\n"));
  const env = {
    DB,
    NETEASE_DB: DB,
    CREDENTIAL_ENC_KEY: Buffer.alloc(32, 7).toString("base64"),
  } as Env;
  const invoke = async () =>
    (
      await netease({
        env,
        signal: new AbortController().signal,
        id: 1,
        tool: "get_playlist",
        data: { params: { arguments: { view: "tracks", playlist_id: "7" } } },
      } as Call)
    ).inlineError;
  let code = 200;
  const send = vi
    .spyOn(DirectFetchTransport.prototype, "send")
    .mockImplementation(async ({ endpoint }) => {
      if (endpoint === "register")
        return { data: { code: 200 }, cookies: ["MUSIC_A=guest-test"] };
      return {
        data: {
          code,
          msg: "hidden",
          playlist: { id: 7, trackCount: 2, trackIds: [{ id: 6 }] },
        },
        cookies: [],
      };
    });
  try {
    expect((await invoke())?.hint).toMatch(/不完整.*重新读取/);
    code = -460;
    const rejected = await invoke();
    expect(rejected?.hint).toContain("-460");
    expect(rejected?.hint).not.toContain("hidden");
    code = 301;
    expect((await invoke())?.hint).toContain("游客");
    code = 405;
    expect((await invoke())?.code).toBe("RATE_LIMITED");
    expect(
      send.mock.calls.filter(([s]) => s.endpoint === "register"),
    ).toHaveLength(2);
    send.mockRejectedValueOnce(new DOMException("timeout", "TimeoutError"));
    expect((await invoke())?.code).toBe("TIMEOUT");
  } finally {
    db.close();
  }
});
async function personalFixture() {
  const { DB, db } = fixture();
  db.exec(migrations("NETEASE_DB").join("\n"));
  const env = {
    DB,
    NETEASE_DB: DB,
    CREDENTIAL_ENC_KEY: Buffer.alloc(32, 7).toString("base64"),
  } as Env;
  const upstream = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", upstream);
  const payload = vi.spyOn(webProtocol, "weapi");
  await account(env).port.connectCookie(async () => ({
    account_id: "7",
    display_name: null,
    credentials: { MUSIC_U: "synthetic-test-session" },
  }));
  const invoke = (tool: string, args: object) =>
    netease({
      env,
      signal: new AbortController().signal,
      id: 1,
      tool,
      data: { params: { arguments: args } },
    } as Call);
  return { db, upstream, payload, invoke };
}

it("projects only binding metadata after verification and splits the same library read", async () => {
  const { db, invoke } = await personalFixture();
  const endpointsSeen: string[] = [];
  vi.spyOn(DirectFetchTransport.prototype, "send").mockImplementation(
    async ({ endpoint }) => {
      endpointsSeen.push(endpoint);
      return {
        cookies: [],
        data:
          endpoint === "verify"
            ? {
                code: 200,
                profile: { nickname: "test", userId: 7, vipType: 1 },
              }
            : {
                code: 200,
                playlist: [
                  { id: 4, userId: 7 },
                  { id: 5, userId: 3 },
                ],
              },
      };
    },
  );
  try {
    const res = await invoke("get_account_status", { verify_account: true });
    const result = JSON.parse(await res.text()).result.structuredContent;
    expect(result).toMatchObject({
      account_id: "7",
      display_name: "test",
      auth_method: "cookie",
      connected_at: expect.any(Number),
      last_verified_at: expect.any(Number),
      last_refreshed_at: null,
      last_error_code: null,
      created_playlist_count: 1,
      subscribed_playlist_count: 1,
    });
    expect(endpointsSeen).toEqual(["verify", "library"]);
    expect(result).not.toHaveProperty("credentials_enc");
  } finally {
    db.close();
  }
});
it("pages all private feeds with scoped cursors, projected summaries and no cache", async () => {
  const { db, upstream, payload, invoke } = await personalFixture();
  const big = "123456789012345678901234";
  const hidden = {
    avatarUrl: "private-marker",
    ipLocation: "private-marker",
    encryptUserId: "private-marker",
  };
  const peer = { userId: big, nickname: "peer", ...hidden },
    me = { userId: 7 };
  const nested = JSON.stringify({ ...hidden, msg: "summary" });
  const quoted = {
    user: { userId: 9, nickname: "private-marker" },
    content: "quoted",
    ...hidden,
  };
  const rows = [
    [
      "comments",
      "v1/user/comments/7",
      { uid: "7", beforeTime: "-1", limit: 20, total: "true" },
      {
        comments: [
          {
            commentId: big,
            time: 90,
            user: peer,
            content: "x".repeat(500),
            resourceJson: nested,
          },
          {
            commentId: 2,
            time: 80,
            resourceJson: JSON.stringify({ name: "track", ...hidden }),
          },
        ],
      },
      { id: big, author_id: big, text: "x".repeat(400) },
      { beforeTime: 80 },
    ],
    [
      "forwards",
      "forwards/get",
      { offset: 0, limit: 20, total: "true" },
      {
        forwards: [
          {
            id: big,
            userId: me.userId,
            json: JSON.stringify({ user: peer, json: nested }),
          },
          {
            id: 2,
            userId: me.userId,
            json: JSON.stringify({
              user: peer,
              json: JSON.stringify({ resource: quoted }),
            }),
          },
          {
            id: 3,
            userId: me.userId,
            json: JSON.stringify({ json: "{broken" }),
          },
        ],
        newCount: 1,
      },
      { text: "summary", author_id: big, author: "peer" },
      { offset: 3 },
    ],
    [
      "notices",
      "msg/notices",
      { time: -1, limit: 20 },
      {
        notices: [
          {
            id: big,
            userId: me.userId,
            notice: JSON.stringify({
              user: peer,
              comment: { ...quoted, content: "reply" },
            }),
            time: 100,
          },
          {
            id: 2,
            userId: me.userId,
            notice: JSON.stringify({
              user: peer,
              track: { ...quoted, json: nested },
            }),
          },
          {
            id: 3,
            userId: me.userId,
            notice: JSON.stringify({ track: { json: "not-json" } }),
          },
        ],
        lastTime: 70,
        lasttime: 15,
      },
      { text: "reply", author_id: big, author: "peer" },
      { time: 70 },
    ],
    [
      "private_users",
      "msg/private/users",
      { offset: 0, limit: 20, total: "true" },
      {
        msgs: [
          {
            user: { id: 42 },
            fromUser: me,
            toUser: peer,
            lastMsg: nested,
            lastMsgTime: 45,
            newMsgCount: 2,
          },
          { user: { id: 43 }, fromUser: peer, toUser: me, lastMsg: "not-json" },
        ],
        newMsgCount: 2,
      },
      {
        id: "42",
        peer_uid: big,
        author_id: "7",
        text: "summary",
        unread: 2,
        time_ms: 45,
      },
      { offset: 2 },
    ],
    [
      "private_history",
      "msg/private/history",
      { userId: big, time: 0, limit: 20, total: "true" },
      { msgs: [{ id: big, fromUser: peer, msg: nested, time: 20 }] },
      { id: big, text: "summary", author: "peer" },
      { time: 20 },
    ],
    [
      "events",
      "v1/event/get",
      { pagesize: 20, lasttime: -1 },
      {
        event: [{ id: big, json: nested, user: peer, showTime: 30 }],
        lasttime: 12,
      },
      { id: big, text: "summary", time_ms: 30 },
      { lasttime: 12 },
    ],
  ] as const;
  try {
    for (const [view, path, body, data, expected, next] of rows) {
      const args = view === "private_history" ? { view, uid: big } : { view };
      const reply = () =>
        new Response(
          JSON.stringify({ code: 200, more: true, ...data }).replaceAll(
            '"' + big + '"',
            big,
          ),
        );
      upstream.mockResolvedValueOnce(reply()).mockResolvedValueOnce(reply());
      const res = await invoke("list_messages", args);
      expect(res.headers.get("X-MCP-Cache")).toBe("bypass");
      const raw = await res.text();
      expect(raw).not.toContain("private-marker");
      const page = JSON.parse(raw).result.structuredContent;
      expect(page).toMatchObject({
        lane: "user",
        stale: false,
        freshness: { cached: false, ttl_sec: 0 },
        next_cursor: expect.any(String),
      });
      expect(page.items[0]).toMatchObject(expected);
      if (view === "forwards" || view === "notices") {
        expect(page.items[1]).toMatchObject({
          author_id: big,
          author: "peer",
          text: view === "forwards" ? "quoted" : "summary",
        });
        expect(page.items[2]).toMatchObject({
          author_id: null,
          author: null,
          text: "",
        });
      }
      if (view === "comments") expect(page.items[1].text).toBe("track");
      if (view === "private_users")
        expect(page.items[1]).toMatchObject({ peer_uid: big, text: "" });
      expect(upstream.mock.calls.at(-1)?.[0]).toBe(
        "https://music.163.com/weapi/" + path,
      );
      expect(payload.mock.calls.at(-1)?.[0]).toEqual({
        ...body,
        csrf_token: "",
      });
      const cursor = page.next_cursor;
      const wrong =
        view === "private_history"
          ? { view, uid: "1", cursor }
          : { view: view === "events" ? "notices" : "events", cursor };
      expect((await invoke("list_messages", wrong)).inlineError?.code).toBe(
        "INVALID_ARGUMENTS",
      );
      const second = await invoke("list_messages", { ...args, cursor });
      expect(payload.mock.calls.at(-1)?.[0]).toEqual({
        ...body,
        ...next,
        csrf_token: "",
      });
      if (!("offset" in next))
        expect(
          JSON.parse(await second.text()).result.structuredContent.next_cursor,
        ).toBeNull();
    }
    upstream.mockResolvedValueOnce(
      Response.json({
        code: 200,
        more: true,
        notices: [{ id: 1, notice: "{broken" }],
      }),
    );
    const empty = await invoke("list_messages", { view: "notices" });
    expect(
      JSON.parse(await empty.text()).result.structuredContent,
    ).toMatchObject({ items: [{ text: "" }], next_cursor: null });
    expect(db.prepare("SELECT * FROM netease_cache").all()).toEqual([]);
  } finally {
    db.close();
  }
});

it("matches, restores and deletes cloud songs only with branch-specific inputs", async () => {
  const { db, upstream, payload, invoke } = await personalFixture();
  const match = { action: "match", song_id: "12", adjust_song_id: "34" };
  const del = {
    action: "delete",
    song_ids: ["12", "13"],
    confirm_delete: true,
  };
  try {
    for (const args of [
      { action: "delete", song_ids: ["1"] },
      { ...del, confirm_delete: false },
      { ...del, song_ids: range(21) },
      { ...del, song_ids: ["1", "1"] },
      { ...del, song_id: "1" },
      { ...match, confirm_delete: false },
      { ...match, adjust_song_id: "01" },
    ]) {
      expect((await invoke("manage_cloud", args)).inlineError).toMatchObject({
        code: "INVALID_ARGUMENTS",
        noWrite: true,
      });
    }
    expect(upstream).not.toHaveBeenCalled();
    for (const [args, path, body, matchData, result] of [
      [
        match,
        "cloud/user/song/match",
        { userId: "7", songId: "12", adjustSongId: "34" },
        { songId: 34 },
        { matched_song_id: "34" },
      ],
      [
        { action: "match", song_id: "34", adjust_song_id: "0" },
        "cloud/user/song/match",
        { userId: "7", songId: "34", adjustSongId: "0" },
        { simpleSong: { id: 12 } },
        { matched_song_id: "12" },
      ],
      [
        del,
        "cloud/del",
        { songIds: ["12", "13"] },
        undefined,
        { deleted_count: 2 },
      ],
    ] as const) {
      upstream.mockResolvedValueOnce(
        Response.json({ code: 200, data: true, matchData }),
      );
      const res = await invoke("manage_cloud", args);
      expect(
        JSON.parse(await res.text()).result.structuredContent,
      ).toMatchObject(result);
      expect(payload.mock.calls.at(-1)?.[0]).toEqual({
        ...body,
        csrf_token: "",
      });
      expect(upstream.mock.calls.at(-1)?.[0]).toBe(
        "https://music.163.com/weapi/" + path,
      );
    }
  } finally {
    db.close();
  }
});

it("does not replay rejected or timed-out cloud and social writes", async () => {
  const { db, upstream, payload, invoke } = await personalFixture();
  try {
    for (const [tool, args, path, body, code] of [
      [
        "manage_cloud",
        { action: "match", song_id: "1", adjust_song_id: "2" },
        "cloud/user/song/match",
        { songId: "1", adjustSongId: "2", userId: "7" },
        400,
      ],
      [
        "manage_cloud",
        { action: "delete", song_ids: ["1"], confirm_delete: true },
        "cloud/del",
        { songIds: ["1"] },
        null,
      ],
      [
        "post_feedback",
        { action: "dislike_daily_track", id: "2" },
        "v2/discovery/recommend/dislike",
        { resId: "2", resType: 4, sceneType: 1 },
        250,
      ],
      [
        "post_feedback",
        { action: "like_episode", id: "3" },
        "resource/like",
        { threadId: "A_DJ_1_3" },
        250,
      ],
      [
        "post_feedback",
        { action: "unlike_episode", id: "3" },
        "resource/unlike",
        { threadId: "A_DJ_1_3" },
        250,
      ],
    ] as const) {
      upstream.mockClear();
      if (code)
        upstream.mockResolvedValueOnce(Response.json({ code, data: false }));
      else
        upstream.mockRejectedValueOnce(
          new DOMException("timeout", "TimeoutError"),
        );
      const res = await invoke(tool, args);
      expect(upstream).toHaveBeenCalledOnce();
      expect(upstream.mock.calls[0]?.[0]).toBe(
        "https://music.163.com/weapi/" + path,
      );
      expect(payload.mock.calls.at(-1)?.[0]).toEqual({
        ...body,
        csrf_token: "",
      });
      expect(res.inlineError?.code).toBe(code ? "REQUEST_FAILED" : "TIMEOUT");
      expect(res.inlineError).not.toHaveProperty("noWrite");
      expect(res.headers.has("Retry-After")).toBe(false);
      expect(
        JSON.parse(JSON.parse(await res.text()).result.content[0].text)
          .retryable,
      ).toBe(false);
    }
  } finally {
    db.close();
  }
});

it("requires explicit publication consent and ownership under lock and invalidates both playlist caches", async () => {
  const { ctx, db, request } = setup();
  const args = {
    action: "make_public",
    playlist_id: "7",
    confirm_public: true,
  } as const;
  try {
    const pubSeed = await ctx.publicCache.lookup("playlist:7", "tracks", "");
    if (!pubSeed.hit) await pubSeed.fill([{ id: "1" }]);
    const usrSeed = await ctx.user!.cache.lookup("playlist:7", "tracks", "");
    if (!usrSeed.hit) await usrSeed.fill([{ id: "1" }]);
    request.mockResolvedValueOnce({
      playlist: { id: "7", userId: "9", trackCount: 0, trackIds: [] },
    });
    await expect(handlers.manage_playlist(args, ctx)).rejects.toMatchObject({
      code: "NOT_OWNER",
    });
    expect(request).toHaveBeenCalledOnce();
    expect((await ctx.publicCache.lookup("playlist:7", "tracks", "")).hit).toBe(
      true,
    );
    expect((await ctx.user!.cache.lookup("playlist:7", "tracks", "")).hit).toBe(
      true,
    );
    request
      .mockResolvedValueOnce({
        playlist: { id: "7", userId: "3", trackCount: 0, trackIds: [] },
      })
      .mockResolvedValueOnce({ code: 200 });
    await handlers.manage_playlist(args, ctx);
    expect(request).toHaveBeenLastCalledWith(
      "playlistPublic",
      { id: "7", privacy: 0 },
      expect.any(AbortSignal),
    );
    expect((await ctx.publicCache.lookup("playlist:7", "tracks", "")).hit).toBe(
      false,
    );
    expect((await ctx.user!.cache.lookup("playlist:7", "tracks", "")).hit).toBe(
      false,
    );
  } finally {
    db.close();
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
    expect(
      (await invoke({ action: "make_public", playlist_id: "7" })).inlineError,
    ).toMatchObject({ code: "INVALID_ARGUMENTS", noWrite: true });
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
    for (const [link, resource_type] of [
      [
        "分享 http://music.163.com/m/share/user/home?id=7（来自客户端）",
        "user",
      ],
      ["https://music.163.com/share/radio/7", "djradio"],
      ["https://y.music.163.com/#/user/home?id=7", "user"],
    ] as const) {
      expect(
        await handlers.get_catalog_entity({ view: "resolve_link", link }, ctx),
      ).toMatchObject({ id: "7", resource_type });
    }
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
  vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await account(env).port.status();
    db.exec(
      "DROP TABLE oauth_requests;DROP TABLE netease_cache;INSERT INTO app_auth_sessions(slug,attempt_id,owner_hash,base_binding_epoch,status,expires_at,next_poll_at,updated_at) VALUES('netease-music','a','owner',0,'expired',0,0,0);INSERT INTO netease_playlist_snapshots(snapshot_id,binding_epoch,playlist_id,action,before_track_ids_json,expected_after_fingerprint,undo_of,status,track_count,created_at) VALUES('expired-snap',1,'7','reorder','[]','fp',NULL,'ready',0,0)",
    );
    await expect(
      router.scheduled({} as ScheduledController, env),
    ).rejects.toThrow();
    expect(reconcileFromCron).toHaveBeenCalledOnce();
    expect(db.prepare("SELECT * FROM app_auth_sessions").all()).toEqual([]);
    expect(
      db
        .prepare(
          "SELECT * FROM netease_playlist_snapshots WHERE snapshot_id='expired-snap'",
        )
        .all(),
    ).toEqual([]);
  } finally {
    db.close();
  }
});
