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
    title: "简版热词",
    path: "search/hot",
    rows: (d) => d.result.hots,
    project: (x) => pick(x, "first second"),
  },
  keyword_matches: {
    title: "关键词补全",
    path: "search/suggest/keyword",
    param: "s",
    rows: (d) => d.result.allMatch,
    project: (x) => pick(x, "keyword type"),
  },
  quality_tags: {
    title: "精品歌单标签",
    path: "playlist/highquality/tags",
    rows: (d) => d.tags,
  },
  playlist_stats: {
    title: "歌单动态统计",
    path: "playlist/detail/dynamic",
    param: "id",
    project: (x) => pick(x, "commentCount shareCount playCount bookedCount"),
  },
  top_artists: {
    title: "热门歌手",
    path: "artist/top",
    rows: (d) => d.artists,
  },
  artist_directory: {
    title: "传统歌手目录",
    path: "artist/list",
    rows: (d) => d.artists,
  },
  reward_songs: {
    title: "赞赏榜歌曲",
    path: "toplist/detail",
    rows: (d) => d.rewardToplist.songs,
  },
  banners: {
    title: "轮播推荐资源",
    path: "banner/get",
    rows: (d) => d.banners,
    project: (x) => pick(x, "typeTitle targetId targetType"),
  },
  radio_categories: {
    title: "非热门播客分类",
    path: "djradio/category/excludehot",
    rows: (d) => d.data,
  },
  radio_picks: {
    title: "分类推荐播客",
    path: "djradio/recommend",
    param: "cateId",
    rows: (d) => d.djRadios,
  },
  episode_picks: {
    title: "节目推荐",
    path: "program/recommend",
    rows: (d) => d.programs,
  },
  radio_sales: {
    title: "播客付费榜目录",
    path: "djradio/toplist/pay",
    rows: (d) => d.data.list,
  },
  radio_gifts: {
    title: "付费精品目录",
    path: "djradio/home/paygift/list",
    rows: (d) => d.data.list,
  },
  host_hourly: {
    title: "主播小时榜",
    path: "dj/toplist/hours",
    rows: (d) => d.data.list,
  },
  host_new: {
    title: "主播新人榜",
    path: "dj/toplist/newcomer",
    rows: (d) => d.data.list,
  },
  host_popular: {
    title: "主播人气榜",
    path: "dj/toplist/popular",
    rows: (d) => d.data.list,
  },
  mv_picks: {
    title: "精选音乐视频",
    path: "personalized/mv",
    rows: (d) => d.result,
  },
  program_picks: {
    title: "精选电台节目",
    path: "personalized/djprogram",
    rows: (d) => d.result,
  },
  exclusive_titles: {
    title: "独家放送目录",
    path: "personalized/privatecontent",
    rows: (d) => d.result,
  },
  chart_previews: {
    title: "榜单曲名摘要",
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
  if (!Object.hasOwn(templates, a.api_id)) throw new ToolFault("无效模板");
  const t: Template = templates[a.api_id as keyof typeof templates];
  if ((a.id && (!t.param || t.param === "s")) || (a.query && t.param !== "s"))
    throw new ToolFault("模板参数不匹配");
  const params: Record<string, string | number> = { limit: a.limit, offset: 0 };
  if (t.param) params[t.param] = need(t.param === "s" ? a.query : a.id);
  if (a.api_id === "hot_words") params.type = 1111;
  const d = await get(t.path, params);
  return {
    api_id: a.api_id,
    results: ensureArray(t.rows ? t.rows(d) : [d])
      .slice(0, a.limit)
      .map(t.project ?? brief),
  };
}
