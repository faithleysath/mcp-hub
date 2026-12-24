import { Fault } from "../upstream/failure";
import { ordinary, rating, rows } from "./ordinary";
import { filter } from "../contracts";
import { pages, snapshot } from "../pagination";
const types = {
  bangumi: 1,
  film: 2,
  documentary: 3,
  chinese_animation: 4,
  tv: 5,
};
const season = (x: any) => ({
  ss: String(x.season_id),
  md: x.media_id ? String(x.media_id) : undefined,
  title: x.title,
  cover: x.cover,
  ...rating(x.rating?.score ?? x.score?.score),
});
export const pgcTools = [
  ordinary(
    "get_season",
    "Season and episodes",
    "Supply exactly one media, season or episode ID to read season metadata and page through episodes.",
    async (a, get) => {
      const ss = a.md
        ? (await get("/pgc/review/user", { media_id: a.md })).media.season_id
        : a.ss;
      if (a.md && Number(ss) === 0)
        throw new Fault("No season found for this media ID", "NOT_FOUND");
      const d = await get(
        "/pgc/view/web/season",
        ss ? { season_id: ss } : { ep_id: a.ep! },
      );
      return {
        ss: String(d.season_id),
        md: String(d.media_id),
        title: d.title,
        description: d.evaluate ?? "",
        ...rating(d.rating?.score),
        views: d.stat.views,
        ...snapshot(
          rows(d.episodes).map((e) => ({
            ep: String(e.id),
            title: e.share_copy ?? e.long_title ?? e.title,
            cid: e.cid ? String(e.cid) : undefined,
            bvid: e.bvid || undefined,
          })),
          a,
        ),
      };
    },
  ),
  ordinary(
    "list_season_filters",
    "Season filters",
    "List field names, labels and values accepted by discover_seasons for a category.",
    async (a, get) => {
      const d = await get("/pgc/season/index/condition", {
        season_type: types[a.type],
        type: 1,
      });
      const fields = rows(d.filter).filter((x) =>
        ["area", "style_id", "year", "is_finish"].includes(x.field),
      );
      fields.unshift({ field: "order", values: rows(d.order) });
      return snapshot(
        fields
          .flatMap((f) =>
            rows(f.values).map((x) => ({
              field: f.field,
              label: x.name,
              value: String(x.value ?? x.keyword ?? x.field),
            })),
          )
          .filter((x) => filter.safeParse(x.value).success),
        a,
      );
    },
  ),
  ordinary(
    "discover_seasons",
    "Season directory",
    "Browse animation, films, documentaries and TV shows. Use filter values from list_season_filters for the same category.",
    async (a, get) =>
      pages(a, 20, async (page, pagesize) => {
        const { type, limit, offset, ...filters } = a;
        const d = await get("/pgc/season/index/result", {
          ...filters,
          season_type: types[type],
          type: 1,
          page,
          pagesize,
        });
        return {
          items: rows(d.list).map(season),
          total: d.total,
          more: d.has_next === undefined ? undefined : Boolean(d.has_next),
        };
      }),
  ),
  ordinary(
    "get_season_timeline",
    "Release calendar",
    "List animation releases grouped by day around today.",
    async (a, get) => {
      const d = await get("/pgc/web/timeline", {
        types: types[a.type],
        before: a.before,
        after: a.after,
      });
      return snapshot(
        rows(d).map((x) => ({
          date: x.date,
          day_of_week: x.day_of_week,
          is_today: Boolean(x.is_today),
          episodes: rows(x.episodes).map((e) => ({
            ss: String(e.season_id),
            ep: e.episode_id ? String(e.episode_id) : undefined,
            title: e.title,
            publish_time: e.pub_time,
          })),
        })),
        a,
      );
    },
  ),
  ordinary(
    "get_season_ranking",
    "Season ranking",
    "Read the three-day or seven-day chart for a season category.",
    async (a, get) =>
      snapshot(
        rows(
          (
            await get("/pgc/web/rank/list", {
              day: a.day,
              season_type: types[a.type],
            })
          ).list,
        ).map(season),
        a,
      ),
  ),
];
