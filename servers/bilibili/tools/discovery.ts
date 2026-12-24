import { ordinary, rating, rows } from "./ordinary";
import { card } from "./video";
import { pages, snapshot } from "../pagination";
import { Fault } from "../upstream/failure";
const web = "/x/web-interface/",
  search = "https://s.search.bilibili.com/main/",
  issues = web + "popular/series/list";
const categories = {
  video: "video",
  user: "bili_user",
  bangumi: "media_bangumi",
  film: "media_ft",
  live_room: "live_room",
  article: "article",
};
function clean(s: string) {
  return s.replace(/<[^>]*>/g, "");
}
function match(type: keyof typeof categories, x: any) {
  switch (type) {
    case "user":
      return {
        type,
        uid: String(x.mid),
        name: clean(x.uname),
        followers: x.fans,
      };
    case "live_room":
      return {
        type,
        room: String(x.roomid),
        uid: String(x.uid),
        author: clean(x.uname),
        title: clean(x.title),
        online: x.online,
        live_status: x.live_status,
      };
    case "article":
      return {
        type,
        cv: String(x.id),
        uid: String(x.mid),
        title: clean(x.title),
        summary: clean(x.desc ?? ""),
        views: x.view,
      };
    case "video":
      return {
        type,
        aid: String(x.aid),
        bvid: x.bvid,
        uid: String(x.mid),
        author: clean(x.author),
        title: clean(x.title),
        views: x.play,
      };
    default:
      return {
        type,
        md: String(x.media_id),
        ss: String(x.season_id),
        title: clean(x.title),
        styles: x.styles ?? "",
        ...rating(x.media_score?.score),
      };
  }
}
function candidates(list: any, limit: number) {
  const items = rows(list)
    .slice(0, limit)
    .map((x) => x.value ?? x.keyword ?? x.show_name);
  return { limit, items, returned: items.length };
}
export const discoveryTools = [
  ordinary(
    "search",
    "Search Bilibili",
    "Find videos, creators, animation, films, live rooms or articles. Only video supports ordering, duration and region filters.",
    async (a, get) =>
      pages(a, 20, async (page) => {
        const q: Record<string, string | number> = {
          search_type: categories[a.type],
          keyword: a.query,
          page,
        };
        if (a.type === "video") {
          q.order = a.order ?? "totalrank";
          q.duration = a.duration ?? 0;
          q.tids = a.region_id ?? 0;
        }
        const d = await get(web + "wbi/search/type", q);
        return {
          items: rows(d.result ?? (d.numResults === 0 ? [] : undefined)).map(
            (x) => match(a.type, x),
          ),
          total: d.numResults,
          more: d.numPages !== undefined ? page < d.numPages : undefined,
        };
      }),
  ),
  ordinary(
    "get_search_suggestions",
    "Search suggestions",
    "Complete a search phrase with a bounded set of suggested queries.",
    async (a, get) =>
      candidates(
        (await get(search + "suggest", { term: a.query })).tag,
        a.limit,
      ),
  ),
  ordinary(
    "get_hot_search",
    "Trending searches",
    "Read a bounded list from the selected trending or hot keyword feed.",
    async (a, get) =>
      candidates(
        a.source === "trending"
          ? (await get(web + "wbi/search/square", { limit: 10 })).trending.list
          : await get(search + "hotword"),
        a.limit,
      ),
  ),
  ordinary(
    "get_popular",
    "Popular videos",
    "Page through the current popular video feed.",
    async (a, get) =>
      pages(a, 20, async (pn, ps) => {
        const d = await get(web + "popular", { pn, ps });
        return {
          items: rows(d.list).map(card),
          more: d.no_more === undefined ? undefined : !d.no_more,
        };
      }),
  ),
  ordinary(
    "get_ranking",
    "Video ranking",
    "Browse the overall chart or a single region in rank order.",
    async (a, get) =>
      snapshot(
        rows(
          (await get(web + "ranking/v2", { rid: a.region_id, type: "all" }))
            .list,
        ).map(card),
        a,
      ),
  ),
  ordinary(
    "list_weekly_issues",
    "Weekly issues",
    "List weekly recommendation issues and their numbers.",
    async (a, get) =>
      snapshot(
        rows((await get(issues)).list).map((x) => ({
          issue: x.number,
          title: x.subject ?? x.name,
        })),
        a,
      ),
  ),
  ordinary(
    "get_weekly_videos",
    "Weekly picks",
    "Read an issue of weekly video picks and recommendation reasons.",
    async (a, get) => {
      const issue = a.issue ?? rows((await get(issues)).list)[0]?.number;
      if (!issue) throw new Fault("No issue available", "NOT_FOUND");
      const d = await get(web + "popular/series/one", { number: issue });
      return {
        issue,
        ...snapshot(
          rows(d.list).map((x) => ({
            ...card(x),
            reason: x.rcmd_reason ?? "",
          })),
          a,
        ),
      };
    },
  ),
  ordinary(
    "get_essentials",
    "Essential videos",
    "Browse the curated collection of classic videos.",
    async (a, get) => {
      const d = await get(web + "popular/precious", { page_size: 20, page: 1 });
      return { title: d.title, ...snapshot(rows(d.list).map(card), a) };
    },
  ),
];
