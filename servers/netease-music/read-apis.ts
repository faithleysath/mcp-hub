import { ToolFault } from "../../shared/mcp";
import type { Get } from "./client";
import { brief, need, pick, type Row } from "./public";
import { ensureArray } from "./normalize";
type Template = {
  title: string;
  path: string;
  param?: "id" | "s" | "cateId";
  rows?: (d: Row) => any[];
  project?: (x: Row) => Row;
};
export const templates = {
  hot_words: {
    title: "Short trending terms",
    path: "search/hot",
    rows: (d) => d.result.hots,
    project: (x) => pick(x, "first second"),
  },
  keyword_matches: {
    title: "Keyword completions",
    path: "search/suggest/keyword",
    param: "s",
    rows: (d) => d.result.allMatch,
    project: (x) => pick(x, "keyword type"),
  },
  quality_tags: {
    title: "Premium playlist tags",
    path: "playlist/highquality/tags",
    rows: (d) => d.tags,
  },
  playlist_stats: {
    title: "Playlist engagement counts",
    path: "playlist/detail/dynamic",
    param: "id",
    project: (x) => pick(x, "commentCount shareCount playCount bookedCount"),
  },
  top_artists: {
    title: "Top artists",
    path: "artist/top",
    rows: (d) => d.artists,
  },
  artist_directory: {
    title: "Unfiltered directory; prefer netease_artist_catalog for filters",
    path: "artist/list",
    rows: (d) => d.artists,
  },
  reward_songs: {
    title: "Tipping chart songs",
    path: "toplist/detail",
    rows: (d) => d.rewardToplist.songs,
  },
  banners: {
    title: "Featured banner targets",
    path: "banner/get",
    rows: (d) => d.banners,
    project: (x) => pick(x, "typeTitle targetId targetType"),
  },
  radio_categories: {
    title: "Non-trending podcast categories",
    path: "djradio/category/excludehot",
    rows: (d) => d.data,
  },
  radio_picks: {
    title: "Podcast picks by category",
    path: "djradio/recommend",
    param: "cateId",
    rows: (d) => d.djRadios,
  },
  episode_picks: {
    title: "Recommended episodes",
    path: "program/recommend",
    rows: (d) => d.programs,
  },
  radio_sales: {
    title: "Paid podcast chart",
    path: "djradio/toplist/pay",
    rows: (d) => d.data.list,
  },
  radio_gifts: {
    title: "Premium podcast gifts",
    path: "djradio/home/paygift/list",
    rows: (d) => d.data.list,
  },
  host_hourly: {
    title: "Hourly host chart",
    path: "dj/toplist/hours",
    rows: (d) => d.data.list,
  },
  host_new: {
    title: "New host chart",
    path: "dj/toplist/newcomer",
    rows: (d) => d.data.list,
  },
  host_popular: {
    title: "Popular host chart",
    path: "dj/toplist/popular",
    rows: (d) => d.data.list,
  },
  mv_picks: {
    title: "MV sample; prefer netease_recommended_public for MV picks",
    path: "personalized/mv",
    rows: (d) => d.result,
  },
  program_picks: {
    title: "Episode sample; prefer netease_recommended_public for programs",
    path: "personalized/djprogram",
    rows: (d) => d.result,
  },
  exclusive_titles: {
    title: "Exclusive releases",
    path: "personalized/privatecontent",
    rows: (d) => d.result,
  },
  chart_previews: {
    title: "Track previews; prefer netease_charts summary for paging",
    path: "toplist/detail",
    rows: (d) => d.list,
    project: (x) => ({
      ...brief(x),
      tracks: x.tracks?.map((t: Row) => pick(t, "first second")),
    }),
  },
} satisfies Record<string, Template>;
export const apiIds = Object.keys(templates) as [
  keyof typeof templates,
  ...(keyof typeof templates)[],
];
export function listTemplates() {
  return {
    results: apiIds.map((api_id) => {
      const t: Template = templates[api_id];
      return {
        api_id,
        title: t.title,
        parameter: t.param === "s" ? "query" : t.param ? "id" : null,
      };
    }),
  };
}
export async function callTemplate(get: Get, a: Row) {
  if (!Object.hasOwn(templates, a.api_id)) throw new ToolFault("Invalid api_id; use netease_list_read_apis");
  const t: Template = templates[a.api_id as keyof typeof templates];
  const field = t.param === "s" ? "query" : "id";
  const params: Record<string, string | number> = { limit: a.limit, offset: 0 };
  if (t.param) params[t.param] = need(field, a[field]);
  if (a.id && (!t.param || field !== "id"))
    throw new ToolFault("Remove id for this api_id");
  if (a.query && (!t.param || field !== "query"))
    throw new ToolFault("Remove query for this api_id");
  if (a.api_id === "hot_words") params.type = 1111;
  const d = await get(t.path, params);
  return {
    api_id: a.api_id,
    results: ensureArray(t.rows ? t.rows(d) : [d])
      .slice(0, a.limit)
      .map(t.project ?? brief),
  };
}
