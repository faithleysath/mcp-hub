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
    const items = [];
    for (const type of ["track", "artist", "album", "playlist"] as const)
      for (const v of array(r[type === "track" ? "songs" : type + "s"]))
        items.push({ ...card(v), resource_type: type });
    return { ...base, items: items.slice(0, a.limit ?? 30) };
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
    r = await search(need(a.query), offset, limit);
  return {
    ...base,
    ...page(
      r,
      r[key] ?? [],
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
  const [endpoint, key] = (
    {
      charts: ["charts", "list"],
      playlists: ["playlists", "playlists"],
      highquality_playlists: ["highQuality", "playlists"],
      new_songs: ["newSongs", "data"],
      new_albums: ["newAlbums", "albums"],
      artists: ["artists", "artists"],
      styles: ["styles", "data"],
      style_songs: ["styleSongs", "data"],
      mvs: ["mvs", "data"],
      podcasts: ["podcasts", "djRadios"],
    } as const
  )[mode];
  const { offset, limit } = bounds(a);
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
  const base = meta("anon");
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
  if (mode === "style_songs") {
    const d = obj(
      await c.anon.request(
        "styleSongs",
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
    return { ...base, ...page(pagination, data.songs, a, pagination.total) };
  }
  if (mode === "highquality_playlists") {
    let lasttime = 0,
      skip = offset;
    const items = [];
    for (let batch = 0; batch < 10; batch++) {
      const d = obj(
        await c.anon.request(
          "highQuality",
          { cat: a.tag ?? "全部", lasttime, limit: 100 },
          c.signal,
        ),
      );
      const rows = arr(d.playlists);
      items.push(...rows.slice(skip).map(card));
      skip = Math.max(0, skip - rows.length);
      if (items.length > limit || !d.more)
        return {
          ...base,
          ...compactPage(
            items.slice(0, limit),
            offset,
            items.length > limit ? offset + limit : null,
            int(d.total),
          ),
        };
      const next = Number(obj(rows.at(-1)).updateTime);
      if (!Number.isSafeInteger(next) || next <= 0 || next === lasttime)
        throw new MusicError("INVALID_RESPONSE");
      lasttime = next;
    }
    throw new MusicError("LIMIT_EXCEEDED");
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
