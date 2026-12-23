import { defineTool, READ_ONLY } from "../../shared/mcp";
import { z } from "zod";
import { id, song, playlist } from "./normalize";
import type { Get } from "./client";
export const limit = z
  .int()
  .min(1)
  .max(50)
  .default(10)
  .describe("Items per page");
export const offset = z
  .int()
  .min(0)
  .max(1000000)
  .default(0)
  .describe("Zero-based start position");
export const paging = { offset, limit };
export const song_id = id.describe("Song ID");
export const artist_id = id.describe("Artist ID");
export const query = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .describe("Search keywords");
export const action = <const T extends string[]>(
  description: string,
  ...values: T
) =>
  z
    .enum(values)
    .default(values[0])
    .describe(`${description}; starts with ${values[0]}`);
export const freshness = z.object({
  cached: z.boolean(),
  age_sec: z.number(),
  ttl_sec: z.number(),
  fetched_at: z.string(),
});
const str = z.string(),
  num = z.number(),
  bool = z.boolean();
const text = str.optional(),
  count = num.optional(),
  scalar = z.union([str, num, bool]).optional();
const brief = z.looseObject({
  id: text,
  name: text,
  artistName: text,
  playCount: count,
  trackCount: count,
  programCount: count,
  publishTime: scalar,
  duration: count,
  score: scalar,
  rank: count,
  category: scalar,
  musicSize: count,
  albumSize: count,
  songCount: count,
  alias: text,
  artist: text,
  podcast_id: text,
});
const mixed = brief.extend({
  ...song.omit({ id: true, name: true }).partial().shape,
  track_count: num.nullable().optional(),
});
const preview = z.array(z.object({ first: text, second: scalar })).optional();
const privilege = z.object({
  st: count,
  fee: count,
  pl: count,
  dl: count,
  fl: count,
  maxbr: count,
  freeTrialPrivilege: scalar,
  playMaxBrLevel: text,
  downloadMaxBrLevel: text,
});
const spec = z.object({
  br: count,
  size: count,
  sr: count,
  vd: count,
  bitDepth: count,
});
const enriched = song.extend({
  fee: num.nullable(),
  privilege: privilege.nullable(),
  quality: z.record(str, spec).optional(),
});
const optionalIds = z.array(str).optional();
const next_offset = num.nullable(),
  next_cursor = str.nullable();
const paged = { total: count, next_offset };
const feed = { results: z.array(brief), ...paged };
const comments = {
  comments: z.array(
    z.object({
      comment_id: str,
      content: str,
      likes: count,
      time: count,
      nickname: str,
    }),
  ),
  total: count,
  next_cursor,
};
const stats = {
  commentCount: count,
  shareCount: count,
  subCount: count,
  likedCount: count,
};
const outputFields = {
  search: {
    type: str,
    results: z.array(mixed.extend({ matches: z.array(str).optional() })),
    ...paged,
  },
  search_discovery: {
    showKeyword: text,
    realkeyword: text,
    results: z
      .array(brief.extend({ searchWord: text, content: text, type: text }))
      .optional(),
  },
  resolve_link: { type: str, id: str, url: str },
  charts: {
    charts: z.array(
      brief.extend({ track_count: num.nullable().optional(), tracks: preview }),
    ),
    total: num,
    next_offset,
  },
  discover_playlists: {
    results: z.array(brief.extend({ track_count: num.nullable().optional() })),
    total: count,
    next_offset: next_offset.optional(),
    next_cursor: next_cursor.optional(),
  },
  songs: {
    songs: z.array(enriched),
    missing_ids: z.array(str),
    omitted_ids: optionalIds,
  },
  playlist: {
    ...playlist.shape,
    description: text,
    playCount: count,
    subscribedCount: count,
    updateTime: count,
    tags: z.array(str).optional(),
    songs: z.array(enriched).optional(),
    missing_ids: optionalIds,
    omitted_ids: optionalIds,
    partial: bool.optional(),
    next_offset: next_offset.optional(),
  },
  lyrics: {
    status: z.enum(["ok", "pure_music", "no_lyric", "uncollected"]),
    format: z.enum(["lrc", "yrc"]),
    has_lyrics: bool,
    has_translation: bool,
    total_lines: num,
    lines: z.array(str),
    translation_lines: z.array(str),
    romanization_lines: z.array(str),
    url: str,
    next_offset,
  },
  artist: {
    ...brief.shape,
    briefDesc: text,
    mvSize: count,
    hot_songs: z.array(song).optional(),
    results: z.array(mixed.extend({ ti: text, txt: text })).optional(),
    total: count,
    next_offset: next_offset.optional(),
  },
  album: {
    ...brief.shape,
    description: text,
    company: text,
    size: count,
    ...stats,
    songs: z.array(song).optional(),
    track_count: count,
    omitted_ids: optionalIds,
    next_offset: next_offset.optional(),
  },
  similar: { results: z.array(mixed), ...paged },
  comments: { ...comments, next_page: num.nullable() },
  comment_replies: comments,
  song_insights: {
    count,
    countDesc: text,
    results: z
      .array(
        z.object({
          id: scalar,
          startTime: count,
          endTime: count,
          role: text,
          artists: z.array(brief).optional(),
          title: text,
          subtitle: text,
          labels: z.array(str).optional(),
        }),
      )
      .optional(),
  },
  new_releases: { results: z.array(mixed), ...paged },
  style_catalog: {
    ...brief.shape,
    desc: text,
    enName: text,
    songNum: count,
    artistNum: count,
    results: z
      .array(mixed.extend({ children: z.array(brief).optional() }))
      .optional(),
    total: count,
    next_offset: next_offset.optional(),
  },
  podcast: {
    ...brief.shape,
    description: text,
    desc: text,
    createTime: count,
    listenerCount: count,
    mainTrackId: scalar,
    lyric_url: str.nullable().optional(),
  },
  discover_podcasts: feed,
  mv: {
    ...brief.shape,
    desc: text,
    briefDesc: text,
    ...stats,
    results: z.array(brief).optional(),
  },
  discover_mvs: feed,
  artist_catalog: feed,
  recommended_public: { results: z.array(brief) },
  covers: { type: str, id, name: text, url: str },
  list_read_apis: {
    results: z.array(
      z.object({
        api_id: str,
        title: str,
        parameter: z.enum(["id", "query"]).nullable(),
      }),
    ),
  },
  call_read_api: {
    api_id: str,
    results: z.array(
      brief.extend({
        first: text,
        second: scalar,
        keyword: text,
        type: scalar,
        commentCount: count,
        shareCount: count,
        bookedCount: count,
        typeTitle: text,
        targetId: scalar,
        targetType: scalar,
        tracks: preview,
      }),
    ),
  },
} satisfies Record<string, z.ZodRawShape>;
export function tool<S extends z.ZodRawShape>(
  key: keyof typeof outputFields,
  title: string,
  description: string,
  shape: S,
  handler: (a: z.output<z.ZodObject<S>>, get: Get) => unknown,
  ttl = 300,
) {
  return defineTool({
    name: "netease_" + key,
    title,
    description,
    input: z.strictObject(shape),
    meta: { ttl },
    annotations: { ...READ_ONLY, openWorldHint: key !== "list_read_apis" },
    output: z.looseObject({
      ...outputFields[key],
      freshness,
      ...("offset" in shape || "cursor" in shape || key === "songs"
        ? { truncated: bool.optional(), notice: text }
        : {}),
    }),
    async handler(a, get: Get) {
      const data = await handler(a, get);
      return {
        ...(data as object),
        freshness: {
          cached: false,
          age_sec: 0,
          ttl_sec: ttl,
          fetched_at: new Date().toISOString(),
        },
      };
    },
  });
}
