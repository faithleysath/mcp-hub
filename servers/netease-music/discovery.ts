import { z } from "zod";
import { Failure } from "./client";
import { id, track, ensureArray } from "./normalize";
import { action, limit, paging, query, tool } from "./schema";
import { brief, need, page, pick, remote, type Row } from "./public";
import { apiIds, callTemplate, listTemplates } from "./read-apis";

function official(value: unknown, lyric = false) {
  if (typeof value !== "string") return null;
  const u = new URL(value);
  if (
    !["https:", "http:"].includes(u.protocol) ||
    u.port ||
    u.username ||
    u.password ||
    !(lyric ? /^d\d+\.music\.126\.net$/ : /^p\d+\.music\.126\.net$/).test(
      u.hostname,
    ) ||
    !(lyric ? /^\/dmusic\/[\w-]+\.json$/ : /\.(jpg|jpeg|png|webp)$/i).test(
      u.pathname,
    )
  )
    return null;
  return "https://" + u.hostname + u.pathname;
}
export const moreTools = [
  tool(
    "new_releases",
    "网易云新发行",
    "按地区浏览新歌速递、新碟上架或全部新碟。新碟上架为全站精选。",
    {
      action: action("songs", "featured", "albums"),
      area: z
        .enum(["ALL", "ZH", "EA", "KR", "JP"])
        .default("ALL")
        .describe("地区：全部、华语、欧美、韩国或日本"),
      ...paging,
    },
    async ({ action, area, offset, limit }, get) => {
      if (action === "songs")
        return page(
          (
            await get("v1/discovery/new/songs", {
              areaId: { ALL: 0, ZH: 7, EA: 96, KR: 16, JP: 8 }[area],
            })
          ).data,
          offset,
          limit,
          track,
        );
      if (action === "featured")
        return page((await get("discovery/newAlbum")).albums, offset, limit);
      const d = await get("album/new", { area, offset, limit });
      return remote(d.albums, offset, limit, d.total);
    },
  ),
  tool(
    "style_catalog",
    "网易云曲风图谱",
    "从曲风目录选择标签，查看介绍或分页找歌曲、专辑、歌手和歌单。",
    {
      action: action(
        "list",
        "detail",
        "songs",
        "albums",
        "artists",
        "playlists",
      ),
      tag_id: id.optional().describe("除目录外使用曲风标签 ID"),
      ...paging,
    },
    async ({ action, tag_id, offset, limit }, get) => {
      if (action === "list")
        return page((await get("tag/list/get")).data, offset, limit, (x) => ({
          ...brief(x),
          children: x.childrenTags?.map(brief),
        }));
      const tagId = need(tag_id);
      if (action === "detail") {
        const { data } = await get("style-tag/home/head", { tagId }, "weapi");
        return {
          ...brief(data),
          ...pick(data, "desc enName songNum artistNum"),
        };
      }
      const kind = {
        songs: "song",
        albums: "album",
        artists: "artist",
        playlists: "playlist",
      }[action];
      const { data } = await get(
        "style-tag/home/" + kind,
        { tagId, size: limit, cursor: offset, sort: 0 },
        "weapi",
      );
      return remote(
        data[action] ?? data[kind],
        offset,
        limit,
        data.page?.total,
        data.page?.more,
        action === "songs" ? track : brief,
      );
    },
  ),
  tool(
    "podcast",
    "播客与声音节目",
    "查播客资料、节目列表、单集详情或官方声音歌词文件。单集和歌词用节目 ID。",
    {
      action: action("detail", "episodes", "episode_detail", "voice_lyric"),
      podcast_id: id.optional().describe("播客 ID，用于详情与节目列表"),
      program_id: id.optional().describe("单集节目 ID"),
      ascending: z.boolean().default(false).describe("按发布时间正序"),
      ...paging,
    },
    async (a, get) => {
      if (a.action === "voice_lyric") {
        const { data } = await get("voice/lyric/get", {
          programId: need(a.program_id),
        });
        return { lyric_url: official(data?.lyricUrl, true) };
      }
      if (a.action === "episodes") {
        const d = await get("dj/program/byradio", {
          radioId: need(a.podcast_id),
          limit: a.limit,
          offset: a.offset,
          asc: a.ascending,
        });
        return remote(d.programs, a.offset, a.limit, d.count, d.more);
      }
      const x =
        a.action === "detail"
          ? (await get("djradio/v2/get", { id: need(a.podcast_id) }, "post"))
              .data
          : (await get("dj/program/detail", { id: need(a.program_id) }, "post"))
              .program;
      return {
        ...brief(x),
        ...pick(x, "description desc createTime listenerCount mainTrackId"),
      };
    },
  ),
  tool(
    "discover_podcasts",
    "播客发现与排行",
    "查播客分类、分类热门播客、播客榜和单集节目榜。",
    {
      action: action("categories", "hot", "toplist", "program_toplist"),
      category_id: id.default("3").describe("热门播客分类 ID"),
      rank: z.enum(["new", "hot"]).default("new").describe("播客榜类型"),
      ...paging,
    },
    async ({ action, category_id, rank, offset, limit }, get) => {
      if (action === "categories")
        return page(
          (await get("djradio/category/get")).categories,
          offset,
          limit,
        );
      const d =
        action === "hot"
          ? await get("djradio/hot", { cateId: category_id, limit, offset })
          : action === "toplist"
            ? await get("djradio/toplist", {
                type: rank === "new" ? 0 : 1,
                offset,
                limit,
              })
            : await get("program/toplist", { offset, limit });
      return remote(
        d.djRadios ?? d.toplist,
        offset,
        limit,
        d.count ?? d.total,
        d.hasMore ?? d.more,
      );
    },
  ),
  tool(
    "mv",
    "音乐视频资料",
    "查询 MV 详情、互动统计或相似作品，不提供视频播放地址。",
    {
      action: action("detail", "stats", "similar"),
      mv_id: id.describe("MV ID"),
    },
    async ({ action, mv_id: id }, get) => {
      if (action === "stats")
        return pick(
          await get(
            "comment/commentthread/info",
            { threadid: "R_MV_5_" + id },
            "post",
          ),
          "likedCount shareCount commentCount",
        );
      if (action === "similar")
        return {
          results: ensureArray(
            (await get("discovery/simiMV", { mvid: id })).mvs,
          ).map(brief),
        };
      const { data } = await get("v1/mv/detail", { id });
      return {
        ...brief(data),
        ...pick(data, "desc briefDesc subCount shareCount commentCount"),
      };
    },
  ),
  tool(
    "discover_mvs",
    "发现音乐视频",
    "浏览 MV 排行榜、全部作品或最新首发。",
    { action: action("toplist", "all", "first"), ...paging },
    async ({ action, offset, limit }, get) => {
      const d = await get("mv/" + action, { limit, offset });
      return remote(d.data, offset, limit, d.count, d.hasMore);
    },
  ),
  tool(
    "artist_catalog",
    "分类浏览歌手",
    "按地区、组合类型和首字母查找歌手。",
    {
      area: z
        .enum(["all", "zh", "western", "jp", "kr", "other"])
        .default("all")
        .describe("地区：全部、华语、欧美、日本、韩国或其他"),
      type: z
        .enum(["all", "male", "female", "group"])
        .default("all")
        .describe("歌手类型"),
      initial: z
        .string()
        .regex(/^[a-zA-Z#]$/)
        .optional()
        .describe("英文字母，或用 # 查其他"),
      ...paging,
    },
    async ({ area, type, initial, limit, offset }, get) => {
      const d = await get("v1/artist/list", {
        type: { all: -1, male: 1, female: 2, group: 3 }[type],
        area: { all: -1, zh: 7, western: 96, jp: 8, kr: 16, other: 0 }[area],
        initial:
          initial === "#" ? 0 : (initial?.toUpperCase().charCodeAt(0) ?? -1),
        total: true,
        limit,
        offset,
      });
      return remote(d.artists, offset, limit, d.total, d.more);
    },
  ),
  tool(
    "recommended_public",
    "网易云公共精选",
    "浏览未登录状态的公共歌单、新歌、MV 或节目精选。",
    {
      kind: z
        .enum(["playlists", "songs", "mvs", "programs"])
        .default("playlists")
        .describe("精选类型"),
      limit,
    },
    async ({ kind, limit }, get) => {
      const { result } = await get(
        "personalized/" +
          {
            playlists: "playlist",
            songs: "newsong",
            mvs: "mv",
            programs: "djprogram",
          }[kind],
        { limit },
      );
      return { results: ensureArray(result).slice(0, limit).map(brief) };
    },
  ),
  tool(
    "covers",
    "获取官方封面",
    "按资源类型和 ID 单独获取官方图片地址；歌曲使用专辑封面。",
    {
      type: z
        .enum(["song", "album", "artist", "playlist", "mv", "podcast"])
        .describe("封面所属资源类型"),
      id: id.describe("资源 ID"),
    },
    async ({ id, type }, get) => {
      let x: Row;
      switch (type) {
        case "song":
          x = (await get("v3/song/detail", { c: '[{"id":' + id + "}]" }))
            .songs[0].al;
          break;
        case "album":
          x = (await get("v1/album/" + id)).album;
          break;
        case "artist":
          x = (await get("artist/head/info/get", { id })).data.artist;
          break;
        case "playlist":
          x = (await get("v6/playlist/detail", { id, n: 1, s: 0 })).playlist;
          break;
        case "mv":
          x = (await get("v1/mv/detail", { id })).data;
          break;
        case "podcast":
          x = (await get("djradio/v2/get", { id }, "post")).data;
          break;
      }
      const url = official(x.coverImgUrl ?? x.cover ?? x.picUrl);
      if (!url || x.name?.startsWith("Разные артисты"))
        throw new Failure("无有效官方封面");
      return { type, id, name: x.name, url };
    },
    3600,
  ),
  tool(
    "list_read_apis",
    "网易云补充查询目录",
    "列出可用的补充只读模板、用途与参数，选定后用 netease_call_read_api 调用。",
    {},
    listTemplates,
    3600,
  ),
  tool(
    "call_read_api",
    "网易云补充查询",
    "只按目录中的模板 ID 查询；不接受网址、路径、请求头或自定义参数。",
    {
      api_id: z.enum(apiIds).describe("目录中的精确模板 ID"),
      id: id.optional().describe("模板指定的资源或分类 ID"),
      query: query.optional().describe("关键词补全模板的搜索词"),
      limit,
    },
    (a, get) => callTemplate(get, a),
  ),
];
