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
    .describe("Thread type; podcasts use the episode ID"),
  resource_id: z
    .string()
    .regex(/^(?:\d{1,20}|[\da-fA-F]{32})$/)
    .optional()
    .describe("Resource ID; videos also accept hexadecimal IDs"),
  song_id: song_id
    .optional()
    .describe("Song ID instead of resource_id for song threads"),
  cursor: z
    .string()
    .regex(/^[\w#:-]{1,160}$/)
    .default("-1")
    .describe("Cursor from the previous comment or reply page"),
  limit: z.int().min(1).max(10).default(5).describe("Comments per page"),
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
    "Search NetEase Music",
    "Find songs, albums, artists, playlists, lyrics, MVs, podcasts, voice clips or users. Use netease_covers for images.",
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
        .describe("Resource type to search"),
      ...paging,
    },
    ({ query, type, offset, limit }, get) =>
      search(get, type, query, offset, limit),
  ),
  tool(
    "search_discovery",
    "Search trends and suggestions",
    "Get trending terms, the suggested search prompt, completions or matches across resource types.",
    {
      action: action(
        "Trends, prompt, suggestions or mixed matches",
        "hot_detail",
        "default",
        "suggest",
        "multimatch",
      ),
      query: query
        .optional()
        .describe("Keywords for suggestions or multi-type matches"),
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
        { s: need("query", query) },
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
    "Resolve NetEase shares",
    "Extract the resource type, ID and canonical URL from an official link, short link or share text.",
    {
      input: z
        .string()
        .trim()
        .min(1)
        .max(4096)
        .describe("Official link or text containing one"),
    },
    (a) => resolveLink(a.input),
    3600,
  ),
  tool(
    "charts",
    "Music charts",
    "Browse charts, track previews or artist rankings. Use netease_playlist for chart tracks.",
    {
      action: action(
        "Chart list, track previews or artist rankings",
        "list",
        "summary",
        "artists",
      ),
      region: z
        .int()
        .min(1)
        .max(4)
        .default(1)
        .describe("Artist chart: 1 Chinese, 2 Western, 3 Korean, 4 Japanese"),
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
    "Discover playlists",
    "Browse categories and hot tags, filter playlists by category or use a time cursor for premium picks.",
    {
      action: action(
        "Categories, tags, category results or premium picks",
        "categories",
        "hot_tags",
        "by_category",
        "highquality",
      ),
      category: z
        .string()
        .trim()
        .min(1)
        .max(40)
        .default("全部")
        .describe("Playlist tag as returned by the catalog"),
      order: z
        .enum(["hot", "new"])
        .default("hot")
        .describe("Sort order within a category"),
      cursor: id
        .default("0")
        .describe("Time cursor for premium playlists only"),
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
    "Playlist details and tracks",
    "Read metadata or page through tracks in original order. Missing IDs are listed separately; offsets follow original positions.",
    {
      playlist_id: id.describe("Playlist or chart ID"),
      action: action("Ordered tracks or playlist metadata", "tracks", "detail"),
      ...paging,
    },
    (a, get) => playlist(get, a.playlist_id, a.action, a.offset, a.limit),
  ),
  tool(
    "songs",
    "Batch song details",
    "Return songs in input order with fees and privileges. Regional restrictions may appear as st=-100. Quality data describes formats only.",
    {
      song_ids: z
        .array(song_id)
        .min(1)
        .max(50)
        .describe("Ordered song IDs; duplicates allowed"),
      include_quality: z
        .boolean()
        .default(false)
        .describe("Fetch quality specs per song; slower"),
    },
    (a, get) => details(get, a.song_ids, a.include_quality),
  ),
  tool(
    "lyrics",
    "Timed lyrics",
    "Get standard or word-level lyrics with standard fallback. Align original, translation and romanization by timestamp, not line index.",
    {
      song_id,
      mode: z
        .enum(["standard", "word_by_word"])
        .default("standard")
        .describe("Preferred lyric timing"),
      include_translation: z
        .boolean()
        .default(true)
        .describe("Include translated lines"),
      include_romanization: z
        .boolean()
        .default(true)
        .describe("Include romanized lines"),
      offset,
      limit: z
        .int()
        .min(1)
        .max(200)
        .default(80)
        .describe("Lines per lyric track"),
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
    "Artist profile and catalog",
    "Read artist details, biography, top 50 tracks, songs, MVs or similar artists. Sort songs by popularity or date.",
    {
      artist_id,
      action: action(
        "Profile, bio, top tracks, songs, MVs or peers",
        "detail",
        "intro",
        "top50",
        "songs",
        "mvs",
        "similar",
      ),
      order: z.enum(["hot", "time"]).default("hot").describe("Song order"),
      ...paging,
    },
    async ({ artist_id: id, action, order, offset, limit }, get) => {
      if (action === "similar") return similar(get, id, offset, limit);
      if (action === "detail") {
        const d = await get("artist/head/info/get", { id });
        const artist = d.data?.artist ?? d.artist;
        if (!artist?.name || artist.name.startsWith("Разные артисты"))
          throw new Failure("Invalid artist data; retry later");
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
        action === "mvs"
          ? await get("artist/mvs", { artistId: id, offset, limit })
          : await get("v1/artist/songs", {
              id,
              order,
              offset,
              limit,
              work_type: 1,
            });
      return remote(
        d.mvs ?? d.songs,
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
    "Album details and tracks",
    "Read album notes, tracks in original order or engagement counts.",
    {
      album_id: id.describe("Album ID"),
      action: action(
        "Tracks, album notes or engagement",
        "tracks",
        "detail",
        "dynamic",
      ),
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
    "Similar music",
    "Find similar songs or playlists from a song, or similar artists from an artist.",
    {
      kind: z
        .enum(["songs", "playlists", "artists"])
        .default("songs")
        .describe("Recommendation type"),
      song_id: song_id.optional().describe("Seed for songs or playlists"),
      artist_id: artist_id.optional().describe("Seed for artists"),
      ...paging,
    },
    async ({ kind, artist_id, song_id, offset, limit }, get) => {
      if (kind === "artists")
        return similar(get, need("artist_id", artist_id), offset, limit);
      const d = await get(
        kind === "songs" ? "discovery/simiSong" : "discovery/simiPlaylist",
        { songid: need("song_id", song_id), offset, limit },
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
    "Public music comments",
    "Read recommended, popular or recent comments. Pass both next_cursor and next_page back as cursor and page.",
    {
      ...thread,
      sort: z
        .enum(["recommend", "hot", "latest"])
        .default("hot")
        .describe("Comment order"),
      page: z
        .int()
        .min(1)
        .max(1000000)
        .default(1)
        .describe("One-based page number"),
    },
    (a, get) => comments(get, a),
    60,
  ),
  tool(
    "comment_replies",
    "Comment replies",
    "Read replies by resource and parent comment ID. Continue with the time cursor.",
    { ...thread, comment_id: id.describe("Parent comment ID") },
    (a, get) => comments(get, a),
    60,
  ),
  tool(
    "song_insights",
    "Song insights",
    "Read song trivia, chorus boundaries in milliseconds, heart counts or creator credits.",
    {
      song_id,
      action: action(
        "Trivia, chorus times, hearts or credits",
        "wiki",
        "chorus",
        "red_count",
        "creators",
      ),
    },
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
