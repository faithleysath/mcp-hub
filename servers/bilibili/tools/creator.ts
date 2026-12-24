import { ordinary, rows } from "./ordinary";
import { pages, snapshot } from "../pagination";
const space = "/x/polymer/web-space/";
export const creatorTools = [
  ordinary(
    "get_user",
    "Creator profile",
    "Read public profile information, follower and following totals, and publication statistics.",
    async ({ uid }, get) => {
      const d = await get("/x/web-interface/card", { mid: uid }),
        s = await get("/x/relation/stat", { vmid: uid }),
        c = d.card;
      return {
        uid: String(c.mid),
        name: c.name,
        sign: c.sign ?? "",
        face: c.face,
        level: c.level_info.current_level,
        followers: s.follower,
        following: s.following,
        videos: d.archive_count,
        articles: d.article_count,
      };
    },
  ),
  ordinary(
    "list_user_collections",
    "Creator collections",
    "Page through one collection kind. Only seasons can be opened with list_collection_videos.",
    async (a, get) =>
      pages(a, 20, async (page_num, page_size) => {
        const d = (
          await get(space + "seasons_series_list", {
            mid: a.uid,
            page_num,
            page_size,
          })
        ).items_lists;
        const season = a.kind === "season";
        const items = rows((season ? d.seasons_list : d.series_list) ?? []).map(
          ({ meta: m }) => ({
            kind: a.kind,
            collection_id: String(season ? m.season_id : m.series_id),
            title: m.name,
            readable: season,
            videos: m.total,
          }),
        );
        return { items };
      }),
  ),
  ordinary(
    "list_collection_videos",
    "Collection videos",
    "Read a creator’s season collection in original or reverse order.",
    async (a, get) =>
      pages(a, 20, async (page_num, page_size) => {
        const d = await get(space + "seasons_archives_list", {
          mid: a.uid,
          season_id: a.collection_id,
          sort_reverse: String(a.sort === "reverse"),
          page_num,
          page_size,
        });
        return {
          total: d.page.total,
          items: rows(d.archives).map((v) => ({
            aid: String(v.aid),
            bvid: v.bvid,
            title: v.title,
            cover: v.pic,
            duration: v.duration,
            views: v.stat.view,
          })),
        };
      }),
  ),
  ordinary(
    "list_user_articles",
    "Creator articles",
    "Browse published articles by date or views.",
    async (a, get) =>
      pages(a, 20, async (pn, ps) => {
        const d = await get("/x/space/wbi/article", {
          mid: a.uid,
          sort: a.sort,
          pn,
          ps,
        });
        return {
          total: d.count,
          items: rows(d.articles ?? []).map((x) => ({
            cv: String(x.id),
            title: x.title,
            summary: x.summary ?? "",
            views: x.stats.view,
            published_at: x.publish_time,
          })),
        };
      }),
  ),
  ordinary(
    "get_article",
    "Article metadata",
    "Read title, summary, creator and statistics, not the article body.",
    async ({ cv }, get) => {
      const d = await get("/x/article/viewinfo", { id: cv });
      return {
        cv,
        title: d.title,
        uid: String(d.mid),
        author: d.author_name,
        summary: d.summary ?? "",
        banner: d.banner_url ?? "",
        views: d.stats.view,
        likes: d.stats.like,
        favorites: d.stats.favorite,
      };
    },
  ),
  ordinary(
    "list_fav_folders",
    "Public favorite folders",
    "List visible favorite folders and their resource totals.",
    async (a, get) =>
      snapshot(
        rows(
          (await get("/x/v3/fav/folder/created/list-all", { up_mid: a.uid }))
            .list,
        ).map((x) => ({
          fid: String(x.id),
          title: x.title,
          resources: x.media_count,
        })),
        a,
      ),
  ),
  ordinary(
    "list_fav_items",
    "Favorite folder items",
    "Browse a public folder or search within it. Unavailable entries retain their position.",
    async (a, get) =>
      pages(a, 20, async (pn, ps) => {
        const d = await get("/x/v3/fav/resource/list", {
          media_id: a.fid,
          pn,
          ps,
          ...(a.query ? { keyword: a.query } : {}),
        });
        return {
          more: d.has_more,
          items: rows(d.medias ?? []).map((x) => ({
            resource_id: String(x.id),
            resource_type: x.type,
            title: x.title,
            available: (x.attr & 1) === 0,
            bvid: x.bvid || undefined,
            uid: x.upper?.mid ? String(x.upper.mid) : undefined,
          })),
        };
      }),
  ),
];
