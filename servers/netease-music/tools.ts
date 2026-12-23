import { z } from "zod";
import { Failure, type Get } from "./client";
import { id, ref, track, list, ensureArray } from "./normalize";
import {
  tool,
  action,
  query,
  paging,
  offset,
  song_id,
  artist_id,
} from "./schema";
import {
  search,
  need,
  brief,
  details,
  lyrics,
  comments,
  page,
  remote,
  pick,
  playlist,
  type Row,
} from "./public";
import { resolveLink } from "./resolve";
import { moreTools } from "./discovery";
const thread = {
  type: z
    .enum(["song", "album", "playlist", "mv", "podcast", "video"])
    .default("song")
    .describe("评论区类型，播客使用节目 ID"),
  resource_id: z
    .string()
    .regex(/^(?:\d{1,20}|[\da-fA-F]{32})$/)
    .optional()
    .describe("资源 ID，视频可用十六进制 ID"),
  song_id: song_id.optional().describe("歌曲 ID，可替代歌曲资源 ID"),
  cursor: z
    .string()
    .regex(/^[\w#:-]{1,160}$/)
    .default("-1")
    .describe("上页返回的评论游标"),
  limit: z.int().min(1).max(10).default(5).describe("本页评论数"),
};
async function similar(
  get: Get,
  artistid: string,
  offset: number,
  limit: number,
) {
  const d = await get("discovery/simiArtist", { artistid });
  return page(d.artists, offset, limit);
}
export const tools = [
  tool(
    "search",
    "搜索网易云音乐",
    "按关键词找歌曲、专辑、歌手、歌单、歌词、MV、播客、声音或用户。封面请另查 netease_covers。",
    {
      query,
      type: z
        .enum([
          "song",
          "album",
          "artist",
          "playlist",
          "lyric",
          "mv",
          "podcast",
          "voice",
          "user",
        ])
        .default("song")
        .describe("搜索对象"),
      ...paging,
    },
    ({ query, type, offset, limit }, get) =>
      search(get, type, query, offset, limit),
  ),
  tool(
    "search_discovery",
    "热搜与联想",
    "查看热搜详情、推荐搜索词，或按关键词查询联想和综合匹配。",
    {
      action: action("hot_detail", "default", "suggest", "multimatch"),
      query: query.optional().describe("联想和综合匹配使用的关键词"),
    },
    async ({ action, query }, get) => {
      if (action === "hot_detail")
        return {
          results: ensureArray(
            (await get("search/chart/detail", { id: "HOT_SEARCH_SONG" })).data
              .itemList,
          ).map((x) => pick(x, "searchWord score content")),
        };
      if (action === "default")
        return pick(
          (await get("search/defaultkeyword/get")).data,
          "showKeyword realkeyword",
        );
      const { result } = await get(
        action === "suggest"
          ? "search/suggest/web"
          : "search/suggest/multimatch",
        { s: need(query) },
      );
      return {
        results: Object.entries(result).flatMap(([type, rows]) =>
          Array.isArray(rows)
            ? rows.filter((x) => x?.name).map((x) => ({ type, ...brief(x) }))
            : [],
        ),
      };
    },
    120,
  ),
  tool(
    "resolve_link",
    "解析网易云分享",
    "从官方链接、短链或分享文案提取资源类型、ID 与标准页面地址。",
    {
      input: z
        .string()
        .trim()
        .min(1)
        .max(4096)
        .describe("官方链接或含链接的分享文案"),
    },
    (a) => resolveLink(a.input),
    3600,
  ),
  tool(
    "charts",
    "网易云排行榜",
    "浏览榜单目录、榜单摘要或歌手榜。榜单曲目用 netease_playlist 查询。",
    {
      action: action("list", "summary", "artists"),
      region: z
        .int()
        .min(1)
        .max(4)
        .default(1)
        .describe("歌手榜：1 华语、2 欧美、3 韩国、4 日本"),
      ...paging,
    },
    async ({ action, region, offset, limit }, get) => {
      const d = await get(
        action === "artists"
          ? "toplist/artist"
          : action === "summary"
            ? "toplist/detail"
            : "toplist",
        action === "artists" ? { type: region } : {},
      );
      const { results, ...rest } = page(
        action === "artists" ? d.list.artists : d.list,
        offset,
        limit,
        (x) =>
          action === "artists"
            ? brief(x)
            : action === "list"
              ? list(x)
              : {
                  ...list(x),
                  tracks: x.tracks?.map((t: Row) => pick(t, "first second")),
                },
      );
      return { charts: results, ...rest };
    },
    3600,
  ),
  tool(
    "discover_playlists",
    "发现歌单",
    "浏览歌单分类和热门标签，按分类找歌单，或按时间游标浏览精品歌单。",
    {
      action: action("categories", "hot_tags", "by_category", "highquality"),
      category: z
        .string()
        .trim()
        .min(1)
        .max(40)
        .default("全部")
        .describe("歌单标签名"),
      order: z.enum(["hot", "new"]).default("hot").describe("分类歌单排序"),
      cursor: id.default("0").describe("精品歌单的时间游标"),
      ...paging,
    },
    async ({ action, category: cat, order, cursor, offset, limit }, get) => {
      if (action === "categories" || action === "hot_tags") {
        const d = await get(
          action === "categories" ? "playlist/catalogue" : "playlist/hottags",
        );
        return page(d.sub ?? d.tags, offset, limit);
      }
      if (action === "highquality") {
        const d = await get(
          "playlist/highquality/list",
          { cat, limit, lasttime: cursor },
          "post",
        );
        return {
          results: ensureArray(d.playlists).map(list),
          next_cursor:
            d.more && /^[1-9]\d{0,19}$/.test(String(d.lasttime))
              ? String(d.lasttime)
              : null,
        };
      }
      const d = await get("playlist/list", { cat, order, offset, limit });
      return remote(d.playlists, offset, limit, d.total, d.more, list);
    },
  ),
  tool(
    "playlist",
    "网易云歌单",
    "查歌单详情或按原顺序分页取曲目。缺失曲目会单列，翻页仍按原始位置推进。",
    {
      playlist_id: id.describe("歌单或榜单 ID"),
      action: action("tracks", "detail"),
      ...paging,
    },
    (a, get) => playlist(get, a.playlist_id, a.action, a.offset, a.limit),
  ),
  tool(
    "songs",
    "批量查询歌曲",
    "按输入顺序返回歌曲、费用标记和权限。海外节点可能因地域版权返回 st=-100，音质仅含规格。",
    {
      song_ids: z
        .array(song_id)
        .min(1)
        .max(50)
        .describe("歌曲 ID 列表，可重复"),
      include_quality: z
        .boolean()
        .default(false)
        .describe("逐首补查音质规格，耗时较长"),
    },
    (a, get) => details(get, a.song_ids, a.include_quality),
  ),
  tool(
    "lyrics",
    "网易云歌词",
    "查普通或逐字歌词，逐字缺失时回退普通歌词。原文、译文与音译保留各自时间戳，按时间而非行号对应。",
    {
      song_id,
      mode: z
        .enum(["standard", "word_by_word"])
        .default("standard")
        .describe("歌词格式偏好"),
      include_translation: z.boolean().default(true).describe("附上译文"),
      include_romanization: z.boolean().default(true).describe("附上音译"),
      offset,
      limit: z.int().min(1).max(200).default(80).describe("各轨返回行数"),
    },
    async (a, get) =>
      lyrics(
        await get("song/lyric/v1", {
          id: a.song_id,
          lv: -1,
          tv: -1,
          rv: -1,
          yv: -1,
          cp: false,
        }),
        a,
      ),
    3600,
  ),
  tool(
    "artist",
    "网易云歌手",
    "查歌手资料、介绍、热门五十首、全部歌曲、专辑、MV 或相似歌手。歌曲可按热度或时间翻页。",
    {
      artist_id,
      action: action(
        "detail",
        "intro",
        "top50",
        "songs",
        "albums",
        "mvs",
        "similar",
      ),
      order: z.enum(["hot", "time"]).default("hot").describe("歌曲排序"),
      ...paging,
    },
    async ({ artist_id: id, action, order, offset, limit }, get) => {
      if (action === "similar") return similar(get, id, offset, limit);
      if (action === "detail") {
        const d = await get("artist/head/info/get", { id });
        const artist = d.data?.artist ?? d.artist;
        if (!artist?.name || artist.name.startsWith("Разные артисты"))
          throw new Failure("歌手资料异常");
        return {
          ...brief(artist),
          ...pick(artist, "briefDesc mvSize"),
          hot_songs: d.hotSongs?.slice(0, limit).map(track),
        };
      }
      if (action === "intro") {
        const d = await get("artist/introduction", { id });
        return {
          ...pick(d, "briefDesc"),
          ...page(d.introduction, offset, limit, (x) => pick(x, "ti txt")),
        };
      }
      if (action === "top50")
        return page(
          (await get("artist/top/song", { id })).songs,
          offset,
          limit,
          track,
        );
      const d =
        action === "albums"
          ? await get("artist/albums/" + id, { offset, limit }, "weapi")
          : action === "mvs"
            ? await get("artist/mvs", { artistId: id, offset, limit })
            : await get("v1/artist/songs", {
                id,
                order,
                offset,
                limit,
                work_type: 1,
              });
      return remote(
        d.hotAlbums ?? d.mvs ?? d.songs,
        offset,
        limit,
        d.total,
        d.more ?? d.hasMore,
        action === "songs" ? track : brief,
      );
    },
  ),
  tool(
    "album",
    "网易云专辑",
    "查询专辑介绍、按原顺序分页查看曲目或获取评论与分享统计。",
    {
      album_id: id.describe("专辑 ID"),
      action: action("tracks", "detail", "dynamic"),
      ...paging,
    },
    async ({ album_id: id, action, offset, limit }, get) => {
      if (action === "dynamic")
        return pick(
          await get("album/detail/dynamic", { id }),
          "commentCount shareCount subCount likedCount",
        );
      const d = await get("v1/album/" + id);
      if (action === "detail")
        return {
          ...brief(d.album),
          ...pick(d.album, "description company size"),
        };
      const { results, total, next_offset } = page(
        d.songs ?? d.album.songs,
        offset,
        limit,
        track,
      );
      return {
        ...ref(d.album),
        songs: results,
        track_count: total,
        next_offset,
      };
    },
  ),
  tool(
    "similar",
    "相似音乐推荐",
    "从歌曲查相似歌曲或相关歌单；从歌手查相似歌手。",
    {
      kind: z
        .enum(["songs", "playlists", "artists"])
        .default("songs")
        .describe("推荐对象"),
      song_id: song_id.optional().describe("推荐歌曲或歌单时用"),
      artist_id: artist_id.optional().describe("推荐歌手时用"),
      ...paging,
    },
    async ({ kind, artist_id, song_id, offset, limit }, get) => {
      if (kind === "artists")
        return similar(get, need(artist_id), offset, limit);
      const d = await get(
        kind === "songs" ? "discovery/simiSong" : "discovery/simiPlaylist",
        { songid: need(song_id), offset, limit },
      );
      return remote(
        d[kind],
        offset,
        limit,
        undefined,
        d.more,
        kind === "songs" ? track : list,
      );
    },
  ),
  tool(
    "comments",
    "网易云公开评论",
    "按推荐、热度或最新浏览公开评论。连续翻页时同时传回上一页的游标与下一页码。",
    {
      ...thread,
      sort: z
        .enum(["recommend", "hot", "latest"])
        .default("hot")
        .describe("评论排序"),
      page: z.int().min(1).max(1000000).default(1).describe("页码，从一开始"),
    },
    (a, get) => comments(get, a),
    60,
  ),
  tool(
    "comment_replies",
    "网易云评论回复",
    "用资源和父评论 ID 读取楼中楼回复，按时间游标继续。",
    { ...thread, comment_id: id.describe("父评论 ID") },
    (a, get) => comments(get, a),
    60,
  ),
  tool(
    "song_insights",
    "歌曲百科",
    "查询音乐百科、标记的副歌起止毫秒、红心数或创作者分工。",
    { song_id, action: action("wiki", "chorus", "red_count", "creators") },
    async ({ song_id: songId, action }, get) => {
      if (action === "chorus")
        return {
          results: ensureArray(
            (await get("song/chorus", { ids: "[" + songId + "]" }, "post"))
              .data,
          ).map((x) => pick(x, "id startTime endTime")),
        };
      if (action === "red_count")
        return pick(
          (await get("song/red/count", { songId })).data,
          "count countDesc",
        );
      if (action === "creators")
        return {
          results: ensureArray(
            (await get("song/creators", { songId })).data.songCreatorsRoleVos,
          ).map((x) => ({
            role: x.roleName,
            artists: ensureArray(x.creatorMetaVOS).map(brief),
          })),
        };
      const d = await get("song/play/about/block/page", { songId });
      const block = ensureArray(d.data.blocks).find(
        (x) =>
          x.uiElement?.mainTitle?.title === "音乐百科" ||
          x.code?.includes("WIKI"),
      );
      return {
        results: (block?.creatives ?? [])
          .flatMap((c: Row) => [c, ...(c.resources ?? [])])
          .map((r: Row) => ({
            title: r.uiElement?.mainTitle?.title,
            subtitle: r.uiElement?.subTitle?.title,
            labels: r.uiElement?.labels?.map((x: Row) => x.title),
          }))
          .filter((r: Row) => r.title || r.subtitle || r.labels?.length),
      };
    },
  ),
  ...moreTools,
];
