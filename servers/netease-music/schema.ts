import { defineTool } from "../../shared/mcp";
import { z } from "zod";
import { id } from "./normalize";
import type { Get } from "./client";
export const limit = z.int().min(1).max(50).default(10).describe("本页条数");
export const offset = z
  .int()
  .min(0)
  .max(1000000)
  .default(0)
  .describe("从零计数的起始位置");
export const paging = { offset, limit };
export const song_id = id.describe("歌曲 ID");
export const artist_id = id.describe("歌手 ID");
export const query = z.string().trim().min(1).max(100).describe("搜索关键词");
export const action = <const T extends string[]>(...values: T) =>
  z.enum(values).default(values[0]).describe("要查询的内容");
export const freshness = z.object({
  cached: z.boolean(),
  age_sec: z.number(),
  ttl_sec: z.number(),
  fetched_at: z.string(),
});
const rows = z.array(
  z.looseObject({ id: z.string().optional(), name: z.string().optional() }),
);
const outputFields: Record<string, z.ZodRawShape> = {
  search: { results: rows, type: z.string() },
  charts: { charts: rows },
  resolve_link: { type: z.string(), id: z.string(), url: z.string() },
  songs: {
    songs: rows,
    missing_ids: z.array(z.string()),
    omitted_ids: z.array(z.string()).optional(),
  },
  playlist: {
    id,
    name: z.string(),
    track_count: z.number().nullable(),
    songs: rows.optional(),
    missing_ids: z.array(z.string()).optional(),
  },
  lyrics: {
    status: z.enum(["ok", "pure_music", "no_lyric", "uncollected"]),
    format: z.enum(["lrc", "yrc"]),
    lines: z.array(z.string()),
    translation_lines: z.array(z.string()),
    romanization_lines: z.array(z.string()),
  },
  covers: { type: z.string(), id, url: z.string() },
  comments: { comments: rows, next_page: z.number().nullable() },
  comment_replies: { comments: rows },
};
for (const name of [
  "similar",
  "discover_playlists",
  "new_releases",
  "discover_podcasts",
  "discover_mvs",
  "artist_catalog",
  "recommended_public",
  "list_read_apis",
  "call_read_api",
])
  outputFields[name] = { results: rows };
export function tool<S extends z.ZodRawShape>(
  key: string,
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
    output: z.looseObject({
      ...outputFields[key],
      freshness,
      truncated: z.boolean().optional(),
      next_offset: z.number().nullable().optional(),
      next_cursor: z.string().nullable().optional(),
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
