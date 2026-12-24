import { delivered, writable } from "../../shared/media";
import { listContract } from "../../shared/lists";
import {
  freshnessSchema as freshness,
  makeFreshness,
} from "../../shared/contracts";
function project(value: any): any {
  if (Array.isArray(value)) return value.map(project);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, v]) => [
      key.replace(/[A-Z]/g, (l) => "_" + l.toLowerCase()),
      project(v),
    ]),
  );
}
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

const str = z.string(),
  num = z.number(),
  bool = z.boolean();
const text = str.optional(),
  count = num.optional(),
  scalar = z.union([str, num, bool]).optional();
const brief = z.object({
  id: text,
  name: text,
  artist_name: text,
  play_count: count,
  track_count: count,
  program_count: count,
  publish_time: scalar,
  duration: count,
  score: scalar,
  rank: count,
  category: scalar,
  music_size: count,
  album_size: count,
  song_count: count,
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
  free_trial_privilege: scalar,
  play_max_br_level: text,
  download_max_br_level: text,
});
const spec = z.object({
  br: count,
  size: count,
  sr: count,
  vd: count,
  bit_depth: count,
});
const enriched = song.extend({
  fee: num.nullable(),
  privilege: privilege.nullable(),
  quality: z
    .object(
      Object.fromEntries(
        "h m l sq hr db jm je sk sks vi vis v"
          .split(" ")
          .map((k) => [k, spec.optional()]),
      ),
    )
    .optional(),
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
  comment_count: count,
  share_count: count,
  sub_count: count,
  liked_count: count,
};
const outputFields = {
  search: {
    type: str,
    results: z.array(mixed.extend({ matches: z.array(str).optional() })),
    ...paged,
  },
  get_search_discovery: {
    show_keyword: text,
    realkeyword: text,
    results: z
      .array(brief.extend({ search_word: text, content: text, type: text }))
      .optional(),
  },
  resolve_link: { type: str, id: str, url: str },
  get_charts: {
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
  get_songs: {
    songs: z.array(enriched),
    missing_ids: z.array(str),
    omitted_ids: optionalIds,
  },
  get_playlist: {
    ...playlist.shape,
    description: text,
    play_count: count,
    subscribed_count: count,
    update_time: count,
    tags: z.array(str).optional(),
    songs: z.array(enriched).optional(),
    missing_ids: optionalIds,
    omitted_ids: optionalIds,
    partial: bool.optional(),
    next_offset: next_offset.optional(),
  },
  get_lyrics: {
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
  get_artist: {
    ...brief.shape,
    brief_desc: text,
    mv_size: count,
    hot_songs: z.array(song).optional(),
    results: z.array(mixed.extend({ ti: text, txt: text })).optional(),
    total: count,
    next_offset: next_offset.optional(),
  },
  get_album: {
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
  find_similar: { results: z.array(mixed), ...paged },
  get_comments: comments,
  get_comment_replies: comments,
  get_song_insights: {
    red_count: count,
    count_desc: text,
    results: z
      .array(
        z.object({
          id: scalar,
          start_time: count,
          end_time: count,
          role: text,
          artists: z.array(brief).optional(),
          title: text,
          subtitle: text,
          labels: z.array(str).optional(),
        }),
      )
      .optional(),
  },
  get_new_releases: { results: z.array(mixed), ...paged },
  get_style_catalog: {
    ...brief.shape,
    desc: text,
    en_name: text,
    song_num: count,
    artist_num: count,
    results: z
      .array(mixed.extend({ children: z.array(brief).optional() }))
      .optional(),
    total: count,
    next_offset: next_offset.optional(),
  },
  get_podcast: {
    ...brief.shape,
    description: text,
    desc: text,
    create_time: count,
    listener_count: count,
    main_track_id: scalar,
    lyric_url: str.nullable().optional(),
  },
  discover_podcasts: feed,
  get_mv: {
    ...brief.shape,
    desc: text,
    brief_desc: text,
    ...stats,
    results: z.array(brief).optional(),
  },
  discover_mvs: feed,
  list_artists: feed,
  get_recommended_public: { results: z.array(brief) },
  get_covers: { ...delivered, type: str, id, name: text, url: str },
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
        comment_count: count,
        share_count: count,
        booked_count: count,
        type_title: text,
        target_id: scalar,
        target_type: scalar,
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
  const output = z.object({
    ...outputFields[key],
    freshness,
    ...("offset" in shape || "cursor" in shape || key === "get_songs"
      ? { truncated: bool.optional(), notice: text }
      : {}),
  });
  const fields = [
    "results",
    "charts",
    "songs",
    "comments",
    "lines",
    "hot_songs",
  ].filter((k) => k in output.shape);
  const page = fields.length ? listContract(output, fields) : null;
  return defineTool({
    name: key,
    title,
    description,
    input: z.strictObject(shape),
    meta: { ttl },
    annotations:
      key === "get_covers"
        ? writable
        : { ...READ_ONLY, openWorldHint: key !== "list_read_apis" },
    output: page?.schema ?? output,
    async handler(a, get: Get) {
      const data = {
        ...project(await handler(a, get)),
        freshness: makeFreshness(ttl),
      };
      return page ? page.project(data, a) : data;
    },
  });
}
