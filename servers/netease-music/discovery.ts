import { imageDelivery } from "../../shared/media";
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
    "get_new_releases",
    "New releases",
    "Browse new songs and albums by region or featured albums across all regions.",
    {
      action: action(
        "New songs, featured albums or all new albums",
        "songs",
        "featured",
        "albums",
      ),
      area: z
        .enum(["ALL", "ZH", "EA", "KR", "JP"])
        .default("ALL")
        .describe("All, Chinese, Western, Korean or Japanese releases"),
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
    "get_style_catalog",
    "Genre catalog",
    "Choose a genre tag, read its description or browse songs, albums, artists and playlists.",
    {
      action: action(
        "Genre list, profile or releases by type",
        "list",
        "detail",
        "songs",
        "albums",
        "artists",
        "playlists",
      ),
      tag_id: id
        .optional()
        .describe("Genre tag ID for all actions except list"),
      ...paging,
    },
    async ({ action, tag_id, offset, limit }, get) => {
      if (action === "list")
        return page((await get("tag/list/get")).data, offset, limit, (x) => ({
          ...brief(x),
          children: x.childrenTags?.map(brief),
        }));
      const tagId = need("tag_id", tag_id);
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
    "get_podcast",
    "Podcasts and episodes",
    "Read podcast or episode metadata or get the official voice lyric file. Use a program ID for episodes and lyrics.",
    {
      action: action(
        "Podcast profile, episode details or lyrics",
        "detail",
        "episode_detail",
        "voice_lyric",
      ),
      podcast_id: id.optional().describe("Podcast ID for channel details"),
      program_id: id.optional().describe("Episode ID for details or lyrics"),
    },
    async (a, get) => {
      if (a.action === "voice_lyric") {
        const { data } = await get("voice/lyric/get", {
          programId: need("program_id", a.program_id),
        });
        return { lyric_url: official(data?.lyricUrl, true) };
      }
      const x =
        a.action === "detail"
          ? (
              await get(
                "djradio/v2/get",
                { id: need("podcast_id", a.podcast_id) },
                "post",
              )
            ).data
          : (
              await get(
                "dj/program/detail",
                { id: need("program_id", a.program_id) },
                "post",
              )
            ).program;
      return {
        ...brief(x),
        ...pick(x, "description desc createTime listenerCount mainTrackId"),
      };
    },
  ),
  tool(
    "discover_podcasts",
    "Discover podcasts",
    "Browse podcast categories, trending channels, podcast rankings and episode charts.",
    {
      action: action(
        "Categories, trending podcasts or charts",
        "categories",
        "hot",
        "toplist",
        "program_toplist",
      ),
      category_id: id
        .default("3")
        .describe("Category ID for trending podcasts"),
      rank: z
        .enum(["new", "hot"])
        .default("new")
        .describe("Podcast chart order"),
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
    "get_mv",
    "Music video details",
    "Read MV metadata, engagement counts or similar videos. No playback URL.",
    {
      action: action(
        "MV profile, counts or similar videos",
        "detail",
        "stats",
        "similar",
      ),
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
    "Discover music videos",
    "Browse MV charts, all videos or premieres.",
    {
      action: action(
        "MV charts, catalog or premieres",
        "toplist",
        "all",
        "first",
      ),
      ...paging,
    },
    async ({ action, offset, limit }, get) => {
      const d = await get("mv/" + action, { limit, offset });
      return remote(d.data, offset, limit, d.count, d.hasMore);
    },
  ),
  tool(
    "list_artists",
    "Artist directory",
    "Filter artists by region, performer type and initial.",
    {
      area: z
        .enum(["all", "zh", "western", "jp", "kr", "other"])
        .default("all")
        .describe("Artist region or language market"),
      type: z
        .enum(["all", "male", "female", "group"])
        .default("all")
        .describe("Solo performer or group filter"),
      initial: z
        .string()
        .regex(/^[a-zA-Z#]$/)
        .optional()
        .describe("Latin initial or # for other names"),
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
    "get_recommended_public",
    "Public recommendations",
    "Browse signed-out picks for playlists, songs, music videos or radio programs.",
    {
      kind: z
        .enum(["playlists", "songs", "mvs", "programs"])
        .default("playlists")
        .describe("Type of public pick"),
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
        { limit: kind === "songs" ? Math.max(limit, 10) : limit },
      );
      return { results: ensureArray(result).slice(0, limit).map(brief) };
    },
  ),
  tool(
    "get_covers",
    "Official cover art",
    "Get official artwork as an inline image. Songs use album artwork.",
    {
      delivery: imageDelivery,
      type: z
        .enum(["song", "album", "artist", "playlist", "mv", "podcast"])
        .describe("Resource type for artwork"),
      id: id.describe("Resource ID"),
    },
    async ({ id, type }, get) => {
      let x: Row;
      switch (type) {
        case "song":
          x = (await get("v3/song/detail", { c: '[{"id":' + id + "}]" }))
            .songs?.[0]?.al;
          if (!x)
            throw new Failure(
              "No official cover found; check the resource ID",
              "NOT_FOUND",
            );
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
        throw new Failure(
          "No official cover found; check the resource ID",
          "NOT_FOUND",
        );
      return { type, id, name: x.name, url };
    },
    3600,
  ),
  tool(
    "list_read_apis",
    "List music read templates",
    "List supplemental read templates and their parameters locally. Call one with call_read_api.",
    {},
    listTemplates,
    3600,
  ),
  tool(
    "call_read_api",
    "Run a music read template",
    "Use an exact template ID from list_read_apis. URLs, paths, headers and custom parameters are not accepted.",
    {
      api_id: z.enum(apiIds).describe("Exact template ID from the catalog"),
      id: id
        .optional()
        .describe("Resource or category ID specified by the template"),
      query: query.optional().describe("Search term for keyword completion"),
      limit,
    },
    (a, get) => callTemplate(get, a),
  ),
];
