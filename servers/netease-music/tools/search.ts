import { MusicError } from "../errors";
import type { MusicHandlers } from "../tools";
import { playlistTags } from "../constants";
import {
  arr,
  obj,
  int,
  array,
  bounds,
  card,
  str,
  meta,
  page,
  compactPage,
  need,
  slice,
} from "./common";
const types = {
  tracks: [1, "songs"],
  playlists: [1000, "playlists"],
  artists: [100, "artists"],
  albums: [10, "albums"],
  lyrics: [1006, "songs"],
  podcasts: [1009, "djRadios"],
  mvs: [1004, "mvs"],
  users: [1002, "userprofiles"],
} as const;
export const search_music: MusicHandlers["search_music"] = async (a, c) => {
  const base = { ...meta("anon"), items: [], next_offset: null };
  const mode = a.mode;
  if (mode === "hot_detail") {
    const d = obj(await c.anon.request("hotDetail", { id: 1 }, c.signal));
    return {
      ...base,
      hot_details: arr(obj(d.data).itemList)
        .slice(0, a.limit ?? 30)
        .map((v) => {
          const x = obj(v);
          return {
            keyword: str(x.searchWord, 64),
            description: str(x.content, 80),
            score: int(x.score),
            icon_type: int(x.iconType),
          };
        }),
    };
  }
  if (mode === "suggest_entities") {
    const r = obj(
      obj(await c.anon.request("suggestions", { s: need(a.query) }, c.signal))
        .result,
    );
    const groups = (["track", "artist", "album", "playlist"] as const).map(
      (type) => ({
        type,
        rows: array(r[type === "track" ? "songs" : type + "s"]),
      }),
    );
    const items = [];
    for (let i = 0; i < Math.max(...groups.map((g) => g.rows.length)); i++)
      for (const { type, rows } of groups)
        if (i < rows.length) {
          items.push({ ...card(rows[i]), resource_type: type });
          if (items.length === (a.limit ?? 30)) return { ...base, items };
        }
    return { ...base, items };
  }
  if (mode === "hot" || mode === "suggest") {
    const data = obj(
      await c.anon.request(
        mode,
        mode === "hot" ? { type: 1111 } : { s: need(a.query) },
        c.signal,
      ),
    );
    return {
      ...base,
      keywords: arr(obj(data.result)[mode === "hot" ? "hots" : "allMatch"])
        .slice(0, a.limit ?? 30)
        .map((v) => str(obj(v).first ?? obj(v).keyword)),
    };
  }
  const [type, key] = types[mode === "batch_tracks" ? "tracks" : mode];
  const search = async (s: string, offset: number, limit: number) =>
    obj(
      obj(
        await c.anon.request(
          "search",
          { type, s, offset, limit, total: true },
          c.signal,
        ),
      ).result,
    );
  if (mode === "batch_tracks") {
    const matches = [];
    for (const query of need(a.queries)) {
      c.signal.throwIfAborted();
      try {
        const result = await search(query, 0, 1),
          v = arr(result.songs ?? [])[0];
        matches.push({ query, track: v ? card(v) : null, failed: false });
      } catch {
        c.signal.throwIfAborted();
        matches.push({ query, track: null, failed: true });
      }
    }
    return { ...base, matches };
  }
  const { offset, limit } = bounds(a),
    r = await search(need(a.query), mode === "podcasts" ? 0 : offset, limit);
  const rewrite = obj(r.queryRewriteInfo);
  const correction =
    rewrite.type === "query_correct" ? str(rewrite.rewriteQuery, 100) : "";
  return {
    ...base,
    ...(correction ? { corrected_query: correction } : {}),
    ...page(
      r,
      mode === "podcasts" ? arr(r[key] ?? []).slice(offset) : (r[key] ?? []),
      a,
      mode === "podcasts" ? r.djRadiosCount : r[key.slice(0, -1) + "Count"],
    ),
  };
};
export const discover_music: MusicHandlers["discover_music"] = async (a, c) => {
  const mode = a.mode;
  if (mode === "playlist_tags")
    return {
      ...meta("local"),
      items: [],
      tags: [...playlistTags],
      next_offset: null,
    };
  const { offset, limit } = bounds(a);
  const base = meta("anon");
  if (mode === "style_head") {
    const d = obj(
      obj(
        await c.anon.request(
          "styleHead",
          { tagId: need(a.style_id) },
          c.signal,
        ),
      ).data,
    );
    return {
      ...base,
      items: [
        {
          ...card({ ...d, trackCount: d.songNum, cover: array(d.cover)[0] }),
          description: str(d.desc, 1000),
        },
      ],
      next_offset: null,
    };
  }
  if (mode === "highquality_playlists") {
    const d = obj(
      await c.anon.request(
        "highQuality",
        { cat: a.tag ?? "全部", lasttime: a.before ?? 0, limit },
        c.signal,
      ),
    );
    const rows = arr(d.playlists);
    const result = compactPage(
      rows.slice(0, limit).map(card),
      0,
      null,
      int(d.total),
    );
    const used = result.items.length;
    const next =
      used < rows.length
        ? int(obj(rows[used - 1]).updateTime)
        : d.more
          ? int(d.lasttime)
          : null;
    if (
      (used < rows.length || d.more) &&
      (!used ||
        !next ||
        next <= 0 ||
        (a.before !== undefined && next >= a.before))
    )
      throw new MusicError("INVALID_RESPONSE");
    return { ...base, ...result, next_offset: null, next_before: next };
  }
  const [endpoint, key] = (
    {
      charts: ["charts", "list"],
      playlists: ["playlists", "playlists"],
      style_albums: ["styleAlbums", "albums"],
      style_artists: ["styleArtists", "artists"],
      style_playlists: ["stylePlaylists", "playlist"],
      top_artists: ["topArtists", "artists"],
      artist_mvs: ["artistMvs", "mvs"],
      top_mvs: ["topMvs", "data"],
      first_mvs: ["firstMvs", "data"],
      similar_mvs: ["similarMvs", "mvs"],
      similar_artists: ["similarArtists", "artists"],
      similar_playlists: ["similarPlaylists", "playlists"],
      podcast_categories: ["podcastCategories", "categories"],
      top_podcasts: ["topPodcasts", "toplist"],
      recommended_podcasts: ["recommendedPodcasts", "djRadios"],
      top_programs: ["topPrograms", "toplist"],
      picked_playlists: ["pickedPlaylists", "result"],
      picked_songs: ["pickedSongs", "result"],
      picked_mvs: ["pickedMvs", "result"],
      picked_programs: ["pickedPrograms", "result"],
      exclusive: ["exclusive", "result"],
      new_songs: ["newSongs", "data"],
      new_albums: ["newAlbums", "albums"],
      artists: ["artists", "artists"],
      styles: ["styles", "data"],
      style_songs: ["styleSongs", "songs"],
      mvs: ["mvs", "data"],
      podcasts: ["podcasts", "djRadios"],
    } as const
  )[mode];
  const area = { ALL: -1, ZH: 7, EA: 96, JP: 8, KR: 16, OTHER: 0 }[
    a.area ?? "ALL"
  ];
  const args = {
    offset,
    limit,
    ...(a.tag ? { cat: a.tag } : {}),
    ...(mode === "playlists" ? { order: a.order ?? "hot" } : {}),
    ...(mode === "new_songs" ? { areaId: Math.max(area, 0) } : {}),
    ...(mode === "new_albums" ? { area: a.area ?? "ALL" } : {}),
    ...(mode === "mvs"
      ? {
          tags: JSON.stringify({
            地区: a.mv_area ?? "全部",
            类型: a.mv_type ?? "全部",
            排序: a.mv_order ?? "上升最快",
          }),
          total: "true",
        }
      : {}),
    ...(mode === "artists"
      ? {
          type: { all: -1, male: 1, female: 2, group: 3 }[a.type ?? "all"],
          area,
          initial:
            a.initial === "#"
              ? 0
              : (a.initial?.toUpperCase().charCodeAt(0) ?? -1),
        }
      : {}),
  };
  if (mode === "artist_mvs") {
    const d = obj(
      await c.anon.request(
        "artistMvs",
        { artistId: need(a.id), offset, limit },
        c.signal,
      ),
    );
    return { ...base, ...page(d, d.mvs, a) };
  }
  // These feeds ignore offset. Page a single bounded selection locally.
  if (
    mode.startsWith("picked_") ||
    mode.startsWith("similar_") ||
    [
      "first_mvs",
      "podcast_categories",
      "recommended_podcasts",
      "top_podcasts",
      "top_programs",
      "exclusive",
    ].includes(mode)
  ) {
    const params = {
      limit: mode === "top_podcasts" || mode === "top_programs" ? 100 : 30,
      ...(mode === "similar_mvs"
        ? { mvid: need(a.id) }
        : mode === "similar_artists"
          ? { artistid: need(a.id) }
          : mode === "similar_playlists"
            ? { songid: need(a.id) }
            : mode === "top_podcasts"
              ? { type: a.order === "new" ? 0 : 1 }
              : {}),
    };
    const d = obj(await c.anon.request(endpoint, params, c.signal));
    const items = arr(d[key]).map((row) => {
      const x = obj(row);
      if (mode === "top_programs" || mode === "picked_programs")
        return card({ ...obj(x.program), copywriter: x.copywriter });
      if (mode === "picked_songs")
        return card({ ...obj(x.song), copywriter: x.copywriter });
      return card(row);
    });
    return { ...base, ...slice(items, a) };
  }
  if (mode === "podcasts" && a.category_id) {
    const d = obj(
      await c.anon.request(
        "categoryPodcasts",
        { cateId: a.category_id, limit, offset },
        c.signal,
      ),
    );
    return { ...base, ...page(d, d.djRadios, a, d.count) };
  }
  if (mode.startsWith("style_")) {
    const d = obj(
      await c.anon.request(
        endpoint,
        {
          tagId: need(a.style_id),
          size: limit,
          cursor: a.sort === 2 ? 0 : offset,
          sort: a.sort ?? 0,
        },
        c.signal,
      ),
    );
    const data = obj(d.data),
      pagination = obj(data.page);
    if (a.sort === 2)
      return { ...base, ...slice(arr(data.songs).slice(0, 30).map(card), a) };
    const rows = arr(data[key]);
    return {
      ...base,
      ...page(
        pagination,
        mode === "style_playlists"
          ? rows.map((v) => ({ ...obj(v), trackCount: obj(v).songCount }))
          : rows,
        a,
        pagination.total,
      ),
    };
  }
  const d = obj(await c.anon.request(endpoint, args, c.signal));
  const rows = d[key],
    nested = obj(rows);
  if (["charts", "new_songs", "styles"].includes(mode))
    return {
      ...base,
      ...slice(
        arr(nested.tags ?? nested.list ?? rows).map((v) => {
          const children = obj(v).childrenTags;
          if (mode !== "styles" || !Array.isArray(children)) return card(v);
          return {
            ...card(v),
            children: children.map((x) => {
              const { id, name } = card(x);
              return { id, name };
            }),
          };
        }),
        a,
      ),
    };
  return {
    ...base,
    ...page(d, nested.songs ?? nested.list ?? rows, a, d.total),
  };
};
