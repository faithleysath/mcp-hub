import { defineTool } from "../../shared/mcp";
import { z } from "zod";
import { type Get } from "./client.ts";
import {
  id,
  count,
  named,
  song,
  playlist,
  page,
  ref,
  track,
  list,
  ordered,
  next,
  clip,
  lines,
  ensureArray,
} from "./normalize.ts";

const offset = count.max(1000000).default(0);
const limit = (def = 10, max = 20) => z.int().min(1).max(max).default(def);
const small = { offset, limit: limit() },
  large = { offset, limit: limit(20, 50) };
const batch = { songs: z.array(song), missing_ids: z.array(id) };
const comment = z.object({
  comment_id: id,
  content: z.string().max(600),
  likes: count,
  time: count,
});
async function details(ids: string[], get: Get) {
  return ensureArray(
    (
      await get("songs", {
        ids: "[" + ids.join(",") + "]",
      })
    ).songs,
  );
}

export const tools = [
  defineTool({
    name: "netease_search",
    title: "搜索网易云音乐",
    description: "按关键词搜索歌曲、歌手或歌单，返回对应类型的结果。",
    meta: { ttl: 300 },
    input: z.strictObject({
      query: z.string().trim().min(1).max(100),
      type: z.enum(["song", "artist", "playlist"]).default("song"),
      ...small,
    }),
    output: z.object({
      type: z.enum(["song", "artist", "playlist"]),
      results: z.array(z.union([song, playlist, named])),
      ...page,
    }),
    handler: async ({ query, type, offset, limit }, get: Get) => {
      const { result } = await get("search", {
        s: query,
        type: { song: 1, artist: 100, playlist: 1000 }[type],
        offset,
        limit,
      });
      const total = result[type + "Count"];
      const rows = ensureArray(
        result[type + "s"] ?? (total === 0 ? [] : undefined),
      ).slice(0, limit);
      const end = offset + rows.length;
      return {
        type,
        results: rows.map(
          type === "song" ? track : type === "artist" ? ref : list,
        ),
        next_offset:
          rows.length && (result.hasMore ?? end < total) ? end : null,
      };
    },
  }),
  defineTool({
    name: "netease_charts",
    title: "音乐排行榜目录",
    description:
      "分页浏览排行榜目录；将榜单 ID 传给 netease_playlist 查询曲目。",
    meta: { ttl: 3600 },
    input: z.strictObject(small),
    output: z.object({ charts: z.array(playlist), ...page }),
    handler: async ({ offset, limit }, get: Get) => {
      const rows = ensureArray((await get("charts", {})).list);
      return {
        charts: rows.slice(offset, offset + limit).map(list),
        next_offset: next(offset, limit, rows.length),
      };
    },
  }),
  defineTool({
    name: "netease_playlist",
    title: "歌单或榜单详情",
    description: "按曲目顺序分页。partial 表示曲目 ID 不全或本页歌曲有缺失。",
    meta: { ttl: 600 },
    input: z.strictObject({ playlist_id: id, ...large }),
    output: named.extend({
      track_count: count,
      ...batch,
      partial: z.boolean(),
      ...page,
    }),
    handler: async ({ playlist_id, offset, limit }, get: Get) => {
      const { playlist: p } = await get("playlist", { id: playlist_id, n: 50 });
      const ids = ensureArray(p.trackIds)
        .slice(offset, offset + limit)
        .map((v) => id.parse(String(v.id)));
      const rows = ensureArray(p.tracks ?? []);
      const present = new Set(rows.map((v) => String(v.id)));
      const missing = ids.filter((i) => !present.has(i));
      const result = ordered(
        ids,
        missing.length
          ? rows.concat(await details([...new Set(missing)], get))
          : rows,
      );
      return {
        ...ref(p),
        track_count: p.trackCount ?? p.trackIds.length,
        ...result,
        partial:
          result.missing_ids.length > 0 || p.trackCount > p.trackIds.length,
        next_offset: next(offset, ids.length, p.trackIds.length),
      };
    },
  }),
  defineTool({
    name: "netease_songs",
    title: "批量查询歌曲",
    description:
      "按歌曲 ID 批量查询歌手、专辑和时长，按输入顺序返回，缺失 ID 见 missing_ids。",
    meta: { ttl: 21600 },
    input: z.strictObject({ song_ids: z.array(id).min(1).max(20) }),
    output: z.object(batch),
    handler: async ({ song_ids }, get: Get) =>
      ordered(song_ids, await details(song_ids, get)),
  }),
  defineTool({
    name: "netease_artist",
    title: "歌手资料与热门歌曲",
    description: "查询歌手简介和热门歌曲。",
    meta: { ttl: 3600 },
    input: z.strictObject({ artist_id: id, limit: limit() }),
    output: named.extend({ description: z.string(), hot_songs: z.array(song) }),
    handler: async ({ artist_id, limit }, get: Get) => {
      const { artist, hotSongs } = await get("artist", {}, artist_id);
      return {
        ...ref(artist),
        description: clip(artist.briefDesc ?? "", 800),
        hot_songs: ensureArray(hotSongs).slice(0, limit).map(track),
      };
    },
  }),
  defineTool({
    name: "netease_album",
    title: "专辑详情与曲目",
    description: "按专辑原序分页查询曲目。",
    meta: { ttl: 21600 },
    input: z.strictObject({ album_id: id, ...large }),
    output: named.extend({
      artists: z.array(named),
      track_count: count,
      songs: z.array(song),
      ...page,
    }),
    handler: async ({ album_id, offset, limit }, get: Get) => {
      const data = await get("album", {}, album_id),
        a = data.album;
      const rows = ensureArray(data.songs ?? a.songs);
      return {
        ...ref(a),
        artists: (a.artists ?? (a.artist ? [a.artist] : [])).map(ref),
        track_count: rows.length,
        songs: rows.slice(offset, offset + limit).map(track),
        next_offset: next(offset, limit, rows.length),
      };
    },
  }),
  defineTool({
    name: "netease_similar",
    title: "相似歌曲或歌单",
    description: "从一首歌曲发现相似歌曲或相关歌单。",
    meta: { ttl: 3600 },
    input: z.strictObject({
      song_id: id,
      kind: z.enum(["songs", "playlists"]).default("songs"),
      limit: limit(5, 10),
    }),
    output: z.object({
      kind: z.enum(["songs", "playlists"]),
      results: z.array(z.union([song, playlist])),
    }),
    handler: async ({ song_id, kind, limit }, get: Get) => {
      const data = await get(
        kind === "songs" ? "similarSongs" : "similarPlaylists",
        { songid: song_id, limit, offset: 0 },
      );
      return {
        kind,
        results: ensureArray(data[kind])
          .slice(0, limit)
          .map((v) => (kind === "songs" ? track(v) : list(v))),
      };
    },
  }),
  defineTool({
    name: "netease_lyrics",
    title: "分页读取歌词与翻译",
    description:
      "按歌曲 ID 获取歌词和可选翻译，按各自的 LRC 行号分页，时间以各自时间戳为准。",
    meta: { ttl: 3600 },
    input: z.strictObject({
      song_id: id,
      include_translation: z.boolean().default(true),
      offset,
      limit: limit(40, 100),
    }),
    output: z.object({
      has_lyrics: z.boolean(),
      has_translation: z.boolean(),
      status: z.enum(["ok", "unavailable"]),
      total_lines: count,
      lines: z.array(z.string()),
      translation_lines: z.array(z.string()),
      url: z.string(),
      ...page,
    }),
    handler: async (
      { song_id, include_translation, offset, limit },
      get: Get,
    ) => {
      const data = await get("lyrics", { id: song_id, lv: -1, tv: -1 });
      const unavailable =
        data.pureMusic === true ||
        data.nolyric === true ||
        data.uncollected === true;
      const original = unavailable ? [] : lines(data.lrc?.lyric);
      const translated = original.length ? lines(data.tlyric?.lyric) : [];
      const total = Math.max(
        original.length,
        include_translation ? translated.length : 0,
      );
      return {
        has_lyrics: !!original.length,
        has_translation: !!translated.length,
        status: original.length ? "ok" : "unavailable",
        total_lines: total,
        lines: original.slice(offset, offset + limit),
        translation_lines: include_translation
          ? translated.slice(offset, offset + limit)
          : [],
        url: "https://music.163.com/song?id=" + song_id,
        next_offset: next(offset, limit, total),
      };
    },
  }),
  defineTool({
    name: "netease_comments",
    title: "公开热评或最新评论",
    description:
      "热评仅分页浏览上游公开首批，最新评论按时间分页。每条最多 300 字。",
    meta: { ttl: 300 },
    input: z.strictObject({
      song_id: id,
      sort: z.enum(["hot", "latest"]).default("hot"),
      offset,
      limit: limit(5, 10),
    }),
    output: z.object({ comments: z.array(comment), ...page }),
    handler: async ({ song_id, sort, offset, limit }, get: Get) => {
      const hot = sort === "hot";
      const data = await get(
        "comments",
        { offset: hot ? 0 : offset, limit },
        song_id,
      );
      const rows = ensureArray(hot ? data.hotComments : data.comments);
      const start = hot ? offset : 0;
      const comments = rows.slice(start, start + limit).map((v) => ({
        comment_id: String(v.commentId),
        content: clip(v.content, 300),
        likes: v.likedCount,
        time: v.time,
      }));
      return {
        comments,
        next_offset: hot
          ? next(offset, limit, rows.length)
          : comments.length &&
              (data.more ?? offset + comments.length < data.total)
            ? offset + comments.length
            : null,
      };
    },
  }),
];
