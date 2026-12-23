import { encodeCursor, decodeCursor } from "../../shared/contracts";
import { z as cursorSchema } from "zod";
import { ToolFault } from "../../shared/mcp";
import { type Get, Failure } from "./client";
import {
  clip,
  ensureArray,
  ref,
  track,
  list,
  ordered,
  next,
  lines,
  id,
} from "./normalize";

export type Row = Record<string, any>;
export function need(field: string, value?: string) {
  if (!value) throw new ToolFault(`Missing required parameter: ${field}`);
  return value;
}
export function pick(row: Row, fields: string) {
  if (!row) throw new Failure("Missing NetEase data; retry later");
  return Object.fromEntries(
    fields.split(" ").flatMap<[string, string | number | boolean]>((k) => {
      const v = row[k];
      if (typeof v === "string") return [[k, clip(v, 800)]];
      return typeof v === "boolean" || typeof v === "number" ? [[k, v]] : [];
    }),
  );
}
export function brief(v: Row) {
  const x = v.baseInfo ?? v.program ?? v.song ?? v;
  const key = x.id ?? x.resourceId ?? x.tagId ?? x.userId ?? x.artistId;
  const name =
    x.name ??
    x.resourceName ??
    x.tagName ??
    x.nickname ??
    x.nickName ??
    x.artistName ??
    x.uiElement?.mainTitle?.title;
  return {
    ...(key != null ? { id: String(key) } : {}),
    ...(name ? { name: clip(name, 100) } : {}),
    ...pick(
      x,
      "artistName playCount trackCount programCount publishTime duration score rank category musicSize albumSize songCount alias",
    ),
    ...(x.artist?.name ? { artist: x.artist.name } : {}),
    ...(x.radio?.id ? { podcast_id: String(x.radio.id) } : {}),
  };
}
export function page(
  rows: any,
  offset: number,
  limit: number,
  map: (x: any) => any = brief,
) {
  const data = ensureArray(rows);
  const results = data.slice(offset, offset + limit).map(map);
  return {
    results,
    next_offset: next(offset, results.length, data.length),
    total: data.length,
  };
}
export function remote(
  rows: any,
  offset: number,
  limit: number,
  total?: number,
  more?: boolean,
  map: (x: any) => any = brief,
) {
  const results = ensureArray(rows).slice(0, limit).map(map);
  const end = offset + results.length;
  return {
    results,
    total,
    next_offset:
      results.length &&
      (more ?? (total == null ? results.length === limit : end < total))
        ? end
        : null,
  };
}
const searchTypes = {
  song: [1, "song"],
  album: [10, "album"],
  artist: [100, "artist"],
  playlist: [1000, "playlist"],
  user: [1002, "userprofile"],
  mv: [1004, "mv"],
  lyric: [1006, "song"],
  podcast: [1009, "djRadio"],
} as const;
export async function search(
  get: Get,
  type: keyof typeof searchTypes | "voice",
  query: string,
  offset: number,
  limit: number,
) {
  if (type === "voice") {
    const { data } = await get(
      "search/voice/get",
      { keyword: query, scene: "normal", offset, limit },
      "post",
    );
    return {
      type,
      ...remote(data.resources, offset, limit, data.totalCount, data.hasMore),
    };
  }
  const [code, key] = searchTypes[type];
  const { result } = await get("cloudsearch/pc", {
    s: query,
    type: code,
    offset,
    limit,
  });
  const total = result[key + "Count"] ?? result[key + "sCount"];
  return {
    type,
    ...remote(
      result[key + "s"] ?? (total === 0 ? [] : undefined),
      offset,
      limit,
      total,
      result.hasMore,
      (x) =>
        type === "song"
          ? track(x)
          : type === "lyric"
            ? {
                ...track(x),
                matches: lines(x.lyrics?.join?.("\n") ?? x.lyric).slice(0, 4),
              }
            : type === "playlist"
              ? list(x)
              : type === "artist"
                ? ref(x)
                : brief(x),
    ),
  };
}
export async function details(
  get: Get,
  ids: string[],
  quality = false,
  embedded: any[] = [],
  privileges: any[] = [],
) {
  const present = new Set(embedded.map((x) => String(x.id)));
  const missing = [...new Set(ids.filter((x) => !present.has(x)))];
  const d = missing.length
    ? await get("v3/song/detail", {
        c: "[" + missing.map((i) => '{"id":' + i + "}").join(",") + "]",
      })
    : { songs: [] };
  const rows = [...embedded, ...ensureArray(d.songs)];
  const priv = new Map<string, Row>(
    [...privileges, ...(d.privileges ?? [])].map((p) => [String(p.id), p]),
  );
  const selected = ordered(ids, rows);
  const specs = new Map<string, Row>();
  if (quality) {
    const queue = [...new Set(selected.songs.map((s) => s.id))];
    await Promise.all(
      Array.from({ length: 5 }, async () => {
        while (queue.length) {
          const songId = queue.shift()!;
          const { data } = await get("song/music/detail/get", { songId });
          specs.set(
            songId,
            Object.fromEntries(
              "h m l sq hr db jm je sk sks vi vis v"
                .split(" ")
                .filter((k) => data[k])
                .map((k) => [k, pick(data[k], "br size sr vd bitDepth")]),
            ),
          );
        }
      }),
    );
  }
  return {
    ...selected,
    songs: selected.songs.map((s) => {
      const row = rows.find((x) => String(x.id) === s.id);
      const p = priv.get(s.id) ?? row.privilege;
      return {
        ...s,
        fee: row.fee ?? p?.fee ?? null,
        privilege: p
          ? pick(
              p,
              "st fee pl dl fl maxbr freeTrialPrivilege playMaxBrLevel downloadMaxBrLevel",
            )
          : null,
        quality: specs.get(s.id),
      };
    }),
  };
}
export async function playlist(
  get: Get,
  key: string,
  action: string,
  offset: number,
  limit: number,
) {
  const { playlist: p, privileges } = await get("v6/playlist/detail", {
    id: key,
    n: 10,
    s: 0,
  });
  const ids = ensureArray(p.trackIds).map((x) => id.parse(String(x.id)));
  if (ids.length !== p.trackCount)
    throw new Failure(
      "Playlist tracks truncated; try a smaller playlist",
      "TRUNCATED",
    );
  if (action === "detail")
    return {
      ...list(p),
      ...pick(p, "description playCount subscribedCount updateTime"),
      tags: p.tags,
    };
  const slice = ids.slice(offset, offset + limit);
  const rows = await details(get, slice, false, p.tracks ?? [], privileges);
  return {
    ...list(p),
    ...rows,
    partial: !!rows.missing_ids.length,
    next_offset: next(offset, slice.length, ids.length),
  };
}
export function lyrics(d: Row, a: Row) {
  const word = a.mode === "word_by_word" && !!d.yrc?.lyric;
  const original = lines((word ? d.yrc : d.lrc)?.lyric);
  const status = d.uncollected
    ? "uncollected"
    : d.pureMusic
      ? "pure_music"
      : d.nolyric || !original.length
        ? "no_lyric"
        : "ok";
  const ok = status === "ok";
  const translation =
    ok && a.include_translation
      ? lines((word && d.ytlrc?.lyric ? d.ytlrc : d.tlyric)?.lyric)
      : [];
  const roma =
    ok && a.include_romanization
      ? lines((word && d.yromalrc?.lyric ? d.yromalrc : d.romalrc)?.lyric)
      : [];
  const slice = (rows: string[]) => rows.slice(a.offset, a.offset + a.limit);
  const total = ok ? original.length : 0;
  return {
    status,
    format: word ? "yrc" : "lrc",
    has_lyrics: ok,
    has_translation: !!translation.length,
    total_lines: total,
    lines: ok ? slice(original) : [],
    translation_lines: slice(translation),
    romanization_lines: slice(roma),
    next_offset: next(
      a.offset,
      a.limit,
      Math.max(total, translation.length, roma.length),
    ),
    url: "https://music.163.com/song?id=" + a.song_id,
  };
}
export async function comments(get: Get, a: Row) {
  const prefix: Record<string, string> = {
    song: "R_SO_4_",
    album: "R_AL_3_",
    playlist: "A_PL_0_",
    mv: "R_MV_5_",
    podcast: "A_DJ_1_",
    video: "R_VI_62_",
  };
  const key = a.resource_id;
  let state = { page: 1, cursor: "-1" };
  if (a.cursor !== undefined)
    try {
      state = decodeCursor(
        a.cursor,
        cursorSchema.strictObject({
          page: cursorSchema.int().min(1).max(1000000),
          cursor: cursorSchema.string().regex(/^[\w#:-]{1,160}$/),
        }),
      );
    } catch {
      throw new ToolFault("Invalid cursor");
    }
  if (a.type !== "video" && !id.safeParse(key).success)
    throw new ToolFault("Invalid resource_id; use a numeric ID");
  const threadId = prefix[a.type] + key;
  const floor = !!a.comment_id;
  const { data } = floor
    ? await get(
        "resource/comment/floor/get",
        {
          threadId,
          parentCommentId: a.comment_id,
          time: state.cursor,
          limit: a.limit,
        },
        "eapi",
      )
    : await get(
        "v2/resource/comments",
        {
          threadId,
          sortType: a.sort === "hot" ? 2 : a.sort === "latest" ? 3 : 1,
          pageNo: state.page,
          pageSize: a.limit,
          cursor: state.cursor,
          showInner: true,
        },
        "eapi",
      );
  const cursor = String((floor ? data.time : data.cursor) ?? "");
  const nextCursor =
    data.hasMore && cursor !== "-1" && /^[\w#:-]{1,160}$/.test(cursor)
      ? cursor
      : null;
  return {
    comments: ensureArray(data.comments)
      .slice(0, a.limit)
      .map((c) => ({
        comment_id: String(c.commentId),
        content: clip(c.content, 300),
        likes: c.likedCount,
        time: c.time,
        nickname: clip(c.user?.nickname ?? "", 50),
      })),
    total: data.totalCount,
    next_cursor: nextCursor
      ? encodeCursor({ cursor: nextCursor, page: state.page + 1 })
      : null,
  };
}
