import { z } from "zod";
import { freshnessSchema } from "../../shared/contracts";
import { limit } from "./shared";
import { short, link } from "./resolve";
export const ttl = {
  resolve_link: 86400,
  search: 60,
  get_search_suggestions: 60,
  get_hot_search: 120,
  get_popular: 60,
  get_ranking: 300,
  list_weekly_issues: 3600,
  get_weekly_videos: 21600,
  get_essentials: 21600,
  get_video: 120,
  get_related: 180,
  get_online: 15,
  get_comments: 30,
  get_comment_replies: 60,
  get_danmaku: 120,
  get_user: 300,
  list_user_collections: 300,
  list_collection_videos: 300,
  list_user_articles: 180,
  get_article: 300,
  list_fav_folders: 120,
  list_fav_items: 120,
  get_season: 600,
  list_season_filters: 21600,
  discover_seasons: 300,
  get_season_timeline: 300,
  get_season_ranking: 600,
  list_live_areas: 21600,
  get_live_room: 15,
  get_overview: 21600,
  get_frames: 0,
  get_transcript: 1800,
};
export const mediaIdTTL = 86400;
export function lifetime(name: string, a: Record<string, any>) {
  if (name === "resolve_link" && !short.test(link(a.input))) return 0;
  if (name === "search" && a.type === "live_room") return 30;
  if (name === "get_weekly_videos" && !a.issue) return 1800;
  if (name === "get_transcript" && a.source === "asr") return 86400;
  return Object.hasOwn(ttl, name) ? ttl[name as keyof typeof ttl] : 0;
}
export const str = z.string(),
  num = z.number(),
  numeric = str.regex(/^[1-9]\d{0,23}$/),
  part = z.int().min(1).max(10000),
  video = str.trim().min(1).max(512).describe("BV, AV or full video URL");
export const page = {
  offset: z
    .int()
    .min(0)
    .max(10000000)
    .default(0)
    .describe("Zero-based result offset"),
  limit: limit(20, 20),
};
export const paging = {
  offset: z.int(),
  limit: z.int(),
  returned: z.int(),
  next_offset: z.int().nullable(),
  total: z.int().optional(),
  truncated: z.boolean().optional(),
};
export const ids = z.strictObject({
  aid: numeric.optional(),
  uid: numeric.optional(),
  cid: numeric.optional(),
  ep: numeric.optional(),
  ss: numeric.optional(),
  md: numeric.optional(),
  room: numeric.optional(),
  fid: numeric.optional(),
  cv: numeric.optional(),
  bvid: str.regex(/^BV[0-9A-Za-z]{10}$/).optional(),
  part: part.optional(),
});
export const core = {
  resolve_link: z.strictObject({
    input: str
      .trim()
      .min(1)
      .max(2048)
      .describe(
        "Resource code, official URL or shared text including a b23.tv link",
      ),
  }),
  get_video: z.strictObject({
    video,
    part: part
      .optional()
      .describe("One-based part; defaults to the URL selection or 1"),
    ...page,
    limit: limit(50, 20),
  }),
  get_related: z.strictObject({ video, ...page }),
  get_online: z.strictObject({ video, cid: numeric.describe("Video part ID") }),
  get_comments: z.strictObject({
    aid: numeric.describe("Video AV number"),
    order: z
      .enum(["hot", "latest"])
      .default("hot")
      .describe("Comment ordering"),
    cursor: str
      .min(1)
      .max(8192)
      .optional()
      .describe("Continuation for the same video and order"),
  }),
  get_comment_replies: z.strictObject({
    aid: numeric.describe("Video AV number"),
    root_rpid: numeric.describe("Top-level comment ID"),
    ...page,
  }),
  get_danmaku: z.strictObject({
    cid: numeric.describe("Part ID"),
    start: z
      .int()
      .min(0)
      .max(86400)
      .default(0)
      .describe("Window start in seconds"),
    duration: limit(300, 60).describe("Window length in seconds"),
    query: str.trim().min(1).max(100).optional().describe("Literal substring"),
    ...page,
    limit: limit(100, 50),
  }),
};
const uid = numeric.describe("Creator UID"),
  fid = numeric.describe("Public folder ID"),
  region = z.int().nonnegative(),
  query = str.trim().min(1).max(80).describe("Search keywords");
const seasonTypes = z.enum([
  "bangumi",
  "film",
  "documentary",
  "chinese_animation",
  "tv",
]);
const type = seasonTypes.default("bangumi").describe("Season category");
const searchType = z.enum([
  "video",
  "user",
  "bangumi",
  "film",
  "live_room",
  "article",
]);
const kind = z.enum(["season", "series"]);
export const filter = str
  .trim()
  .min(1)
  .max(80)
  .regex(/^[0-9,.:\[\]() -]+$/);
export const inputs = {
  search: z
    .strictObject({
      query,
      type: searchType.default("video").describe("Resource category"),
      order: z
        .enum(["totalrank", "click", "pubdate", "dm", "stow"])
        .optional()
        .describe("Video relevance, views, publication, danmaku or favorites"),
      duration: z
        .int()
        .min(0)
        .max(4)
        .optional()
        .describe(
          "Video length buckets: any, under ten, ten to thirty, thirty to sixty, longer (minutes)",
        ),
      region_id: region.optional().describe("Video region number"),
      ...page,
    })
    .refine(
      (a) =>
        a.type === "video" ||
        (a.order === undefined &&
          a.duration === undefined &&
          a.region_id === undefined),
    ),
  get_search_suggestions: z.strictObject({ query, limit: limit(10, 10) }),
  get_hot_search: z.strictObject({
    source: z
      .enum(["trending", "hotword"])
      .default("trending")
      .describe("Trending searches or hot keywords"),
    limit: limit(10, 10),
  }),
  get_popular: z.strictObject(page),
  get_ranking: z.strictObject({
    region_id: region
      .default(0)
      .describe("Video region number; zero includes all regions"),
    ...page,
  }),
  list_weekly_issues: z.strictObject(page),
  get_weekly_videos: z.strictObject({
    issue: z
      .int()
      .positive()
      .optional()
      .describe("Weekly issue number; omit for the latest"),
    ...page,
  }),
  get_essentials: z.strictObject(page),
  get_user: z.strictObject({ uid }),
  list_user_collections: z.strictObject({
    uid,
    kind: kind
      .default("season")
      .describe("Readable seasons or metadata-only series"),
    ...page,
  }),
  list_collection_videos: z.strictObject({
    uid,
    collection_id: numeric.describe("Readable collection ID"),
    sort: z
      .enum(["default", "reverse"])
      .default("default")
      .describe("Original or reverse sequence"),
    ...page,
  }),
  list_user_articles: z.strictObject({
    uid,
    sort: z
      .enum(["publish_time", "view"])
      .default("publish_time")
      .describe("Sort by release time or views"),
    ...page,
  }),
  get_article: z.strictObject({
    cv: numeric.describe("Article number without the cv prefix"),
  }),
  list_fav_folders: z.strictObject({ uid, ...page }),
  list_fav_items: z.strictObject({
    fid,
    query: query.optional().describe("Keywords within this folder"),
    ...page,
  }),
  get_season: z
    .strictObject({
      md: numeric.optional().describe("Media ID"),
      ss: numeric.optional().describe("Season ID"),
      ep: numeric.optional().describe("Episode ID"),
      ...page,
    })
    .refine((a) => [a.md, a.ss, a.ep].filter(Boolean).length === 1),
  list_season_filters: z.strictObject({ type, ...page }),
  discover_seasons: z.strictObject({
    type,
    order: filter.optional().describe("Sort code"),
    area: filter.optional().describe("Production area code"),
    style_id: filter.optional().describe("Genre code"),
    year: filter.optional().describe("Release year token"),
    is_finish: filter.optional().describe("Completion status code"),
    ...page,
  }),
  get_season_timeline: z.strictObject({
    type: z
      .enum(["bangumi", "chinese_animation"])
      .default("bangumi")
      .describe("Animation category"),
    before: z.int().min(0).max(7).default(3).describe("Days before today"),
    after: z.int().min(0).max(7).default(3).describe("Days after today"),
    ...page,
  }),
  get_season_ranking: z.strictObject({
    type,
    day: z.literal([3, 7]).default(3).describe("Ranking period in days"),
    ...page,
  }),
  list_live_areas: z.strictObject({
    parent_id: numeric.optional().describe("Restrict to one parent area"),
    ...page,
  }),
  get_live_room: z.strictObject({
    room: numeric.describe("Full or short live room ID"),
  }),
};
export const schemas = new Map<string, z.ZodObject>(
  Object.entries({ ...core, ...inputs }),
);
export function valid(d: any): boolean {
  return (
    !!d &&
    typeof d === "object" &&
    !d.degraded &&
    !d.truncated &&
    d.v_voucher == null &&
    d.data?.v_voucher == null &&
    !Array.isArray(d) &&
    Object.keys(d).some((k) => k !== "freshness") &&
    !d.error &&
    !d.isError &&
    (!("items" in d) || (Array.isArray(d.items) && d.items.length > 0))
  );
}
const fresh = { freshness: freshnessSchema, truncated: z.boolean().optional() };
const summary = z.strictObject({
  aid: numeric,
  bvid: str.regex(/^BV[0-9A-Za-z]{10}$/),
  title: str,
  author: str,
  uid: numeric,
  views: num,
  cover: str,
  duration: num,
});
const partInfo = z.strictObject({
  cid: numeric,
  part: z.int().positive(),
  title: str,
  duration: num,
});
const comment = z.strictObject({
  rpid: numeric,
  uid: numeric,
  author: str,
  text: str,
  likes: num,
  replies: num,
  published_at: num,
});
const list = <T extends z.ZodType>(item: T) =>
  z.strictObject({ ...fresh, ...paging, items: z.array(item) });
const candidates = z.strictObject({
  ...fresh,
  limit: z.int(),
  returned: z.int(),
  items: z.array(str),
});
const named = { title: str, cover: str };
const season = z.strictObject({
  ...named,
  ss: numeric,
  md: numeric.optional(),
  rating: num.optional(),
});
const searchItem = z.union([
  z.strictObject({
    type: z.literal("video"),
    aid: numeric,
    bvid: str,
    title: str,
    uid: numeric,
    author: str,
    views: num,
  }),
  z.strictObject({
    type: z.literal("user"),
    uid: numeric,
    name: str,
    followers: num,
  }),
  z.strictObject({
    type: z.literal("live_room"),
    room: numeric,
    uid: numeric,
    author: str,
    title: str,
    online: num,
    live_status: num,
  }),
  z.strictObject({
    type: z.literal("article"),
    cv: numeric,
    uid: numeric,
    title: str,
    summary: str,
    views: num,
  }),
  z.strictObject({
    type: z.literal(["bangumi", "film"]),
    md: numeric,
    ss: numeric,
    title: str,
    styles: str,
    rating: num.optional(),
  }),
]);
const episode = z.strictObject({
  ep: numeric,
  title: str,
  cid: numeric.optional(),
  bvid: str.optional(),
});
export const outputs = {
  search: list(searchItem),
  get_search_suggestions: candidates,
  get_hot_search: candidates,
  get_popular: list(summary),
  get_ranking: list(summary),
  list_weekly_issues: list(z.strictObject({ issue: z.int(), title: str })),
  get_weekly_videos: list(summary.extend({ reason: str })).extend({
    issue: z.int(),
  }),
  get_essentials: list(summary).extend({ title: str }),
  get_user: z.strictObject({
    ...fresh,
    uid: numeric,
    name: str,
    sign: str,
    face: str,
    level: num,
    followers: num,
    following: num,
    videos: num,
    articles: num,
  }),
  list_user_collections: list(
    z.strictObject({
      kind,
      collection_id: numeric,
      title: str,
      readable: z.boolean(),
      videos: num,
    }),
  ),
  list_collection_videos: list(
    z.strictObject({
      aid: numeric,
      bvid: str,
      ...named,
      duration: num,
      views: num,
    }),
  ),
  list_user_articles: list(
    z.strictObject({
      cv: numeric,
      title: str,
      summary: str,
      views: num,
      published_at: num,
    }),
  ),
  get_article: z.strictObject({
    ...fresh,
    cv: numeric,
    title: str,
    uid: numeric,
    author: str,
    summary: str,
    banner: str,
    views: num,
    likes: num,
    favorites: num,
  }),
  list_fav_folders: list(
    z.strictObject({ fid: numeric, title: str, resources: num }),
  ),
  list_fav_items: list(
    z.strictObject({
      resource_id: numeric,
      resource_type: num,
      title: str,
      available: z.boolean(),
      bvid: str.optional(),
      uid: numeric.optional(),
    }),
  ),
  get_season: list(episode).extend({
    ss: numeric,
    md: numeric,
    title: str,
    description: str,
    rating: num.optional(),
    views: num,
  }),
  list_season_filters: list(
    z.strictObject({
      field: z.enum(["order", "area", "style_id", "year", "is_finish"]),
      label: str,
      value: str,
    }),
  ),
  discover_seasons: list(season),
  get_season_timeline: list(
    z.strictObject({
      date: str,
      day_of_week: num,
      is_today: z.boolean(),
      episodes: z.array(
        z.strictObject({
          ss: numeric,
          ep: numeric.optional(),
          title: str,
          publish_time: str,
        }),
      ),
    }),
  ),
  get_season_ranking: list(season),
  list_live_areas: list(
    z.strictObject({
      area_id: numeric,
      name: str,
      parent_id: numeric,
      parent: str,
    }),
  ),
  get_live_room: z.strictObject({
    ...fresh,
    room: numeric,
    short_id: numeric.optional(),
    uid: numeric,
    title: str,
    description: str,
    status: z.enum(["offline", "live", "replay"]),
    online: num,
    area: str,
    live_time: str,
  }),
  get_video: summary.extend({
    ...fresh,
    ...paging,
    description: str,
    published_at: num,
    likes: num,
    coins: num,
    favorites: num,
    shares: num,
    danmaku: num,
    replies: num,
    tags: z.array(str),
    collection: z
      .strictObject({ id: numeric, title: str, total: num })
      .optional(),
    selected_part: partInfo,
    items: z.array(partInfo),
  }),
  get_related: z.strictObject({ ...fresh, ...paging, items: z.array(summary) }),
  get_online: z.strictObject({
    ...fresh,
    cid: numeric,
    total: str,
    web_online: str,
  }),
  get_comments: z.strictObject({
    ...fresh,
    items: z.array(comment),
    returned: z.int(),
    next_cursor: str.nullable(),
    degraded: z.boolean().optional(),
    notice: str.optional(),
  }),
  get_comment_replies: z.strictObject({
    ...fresh,
    ...paging,
    items: z.array(comment),
  }),
  get_danmaku: z.strictObject({
    ...fresh,
    ...paging,
    items: z.array(z.strictObject({ time: num, text: str })),
  }),
};
export const outputSchemas = new Map<string, z.ZodObject>(
  Object.entries(outputs),
);
