import { MusicError } from "../errors";
import { z } from "zod";
import {
  encodeCursor,
  decodeCursor,
  resourceIdPattern,
} from "../../../shared/contracts";
import { neteasePlaybackEnabled } from "../../../shared/policy";
import type { MusicHandlers } from "../tools";
import {
  arr,
  obj,
  rid,
  int,
  card,
  entity,
  meta,
  user,
  need,
  slice,
  bounds,
  page,
  str,
  thread,
} from "./common";
import { songs } from "./playlist";

export const get_track: MusicHandlers["get_track"] = async (a, c) => {
  if (a.view === "playback_url") {
    if (!neteasePlaybackEnabled) throw new MusicError("PLAYBACK_DISABLED");
    const ids = [...new Set(need(a.track_ids))];
    const d = obj(
      await user(c).api.request(
        "playback_url",
        {
          ids,
          level: a.quality ?? "standard",
          encodeType: "flac",
          ...(a.quality === "sky" ? { immerseType: "c51" } : {}),
        },
        c.signal,
      ),
    );
    const records = new Map(arr(d.data).map((v) => [rid(obj(v).id), obj(v)]));
    return {
      ...meta("user"),
      playback: ids.map((id) => {
        const x = records.get(id),
          trial = obj(x?.freeTrialInfo),
          is_trial = !!x?.freeTrialInfo;
        const url =
          x?.code === 200 &&
          typeof x.url === "string" &&
          /^https?:\/\//.test(x.url)
            ? x.url
            : null;
        return {
          id,
          url,
          status: !x
            ? ("missing" as const)
            : !url
              ? ("unavailable" as const)
              : is_trial
                ? ("trial" as const)
                : ("available" as const),
          is_trial,
          trial_start_ms:
            int(trial.start) == null ? null : Number(trial.start) * 1000,
          trial_end_ms:
            int(trial.end) == null ? null : Number(trial.end) * 1000,
          actual_quality: str(x?.level) || null,
          size_bytes: int(x?.size),
          md5: str(x?.md5) || null,
          expires_in_sec: int(x?.expi),
        };
      }),
    };
  }
  if (a.view === "detail") {
    const ids = need(a.track_ids),
      result = await songs(c, ids),
      data = new Map(result.items.map((x) => [x.id, x]));
    return {
      ...meta("anon", 21600, result.at),
      items: ids.map((id) => ({
        ...data.get(id),
        id,
        name: data.get(id)?.name ?? "",
      })),
    };
  }
  const id = need(a.track_id);
  if (a.view === "lyrics") {
    const entry = await c.publicCache.lookup(
      id,
      "lyrics",
      String(!!a.include_yrc),
    );
    const d = entry.hit
      ? null
      : obj(
          await c.anon.request(
            "lyrics",
            { id, lv: -1, tv: -1, rv: -1, yv: a.include_yrc ? -1 : 0 },
            c.signal,
          ),
        );
    function line(key: string) {
      return str(obj(d?.[key]).lyric, 2001);
    }
    const full = entry.hit
      ? entry.value
      : {
          lrc: line("lrc"),
          translation: line("tlyric"),
          romanization: line("romalrc"),
          ...(a.include_yrc ? { yrc: line("yrc") } : {}),
        };
    if (!entry.hit) await entry.fill(full);
    const truncated = Object.values(full).some((v) => v && v.length > 2000);
    return {
      ...meta("anon", 86400, entry.hit ? entry.fetched_at : undefined),
      lyrics: {
        ...full,
        lrc: full.lrc.slice(0, 2000),
        translation: full.translation?.slice(0, 2000),
        romanization: full.romanization?.slice(0, 2000),
        yrc: full.yrc?.slice(0, 2000),
      },
      truncated,
    };
  }
  const d = obj(
      await c.anon.request(
        a.view,
        { songId: id, limit: 20, offset: 0 },
        c.signal,
      ),
    ),
    data = obj(d.data);
  if (a.view === "wiki") {
    const block = Array.isArray(data.blocks)
      ? obj(data.blocks.find((x) => obj(x).code === "SONG_WIKI_SUMMARY"))
      : {};
    const summary = str(
      data.summary ??
        obj(block.extInfo).summary ??
        obj(obj(block.uiElement).mainTitle).title,
      4001,
    );
    if (!summary) throw new MusicError("NOT_FOUND");
    return {
      ...meta("anon"),
      summary: summary.slice(0, 4000),
      truncated: summary.length > 4000,
    };
  }
  return {
    ...meta("anon"),
    items: arr(d.songs ?? data.songs ?? data.list ?? d.data)
      .slice(0, 20)
      .map((x) => card(obj(x).song ?? x)),
  };
};
async function resolve(link: string, signal: AbortSignal) {
  let url = new URL(link);
  for (let hop = 0; hop <= 3; hop++) {
    if (url.protocol !== "https:" || url.username || url.password || url.port)
      break;
    if (["music.163.com", "y.music.163.com"].includes(url.hostname)) {
      if (url.hash.startsWith("#//")) break;
      if (url.hash.startsWith("#/"))
        url = new URL(url.hash.slice(1), "https://music.163.com");
      if (
        url.hostname !== "music.163.com" &&
        url.hostname !== "y.music.163.com"
      )
        break;
      const match =
        /^\/(?:m\/)?(song|playlist|album|artist|mv|djradio|program)(?:\/(\d+))?\/?$/.exec(
          url.pathname,
        );
      if (!match) break;
      const id = url.searchParams.get("id") ?? match[2];
      if (!id || !resourceIdPattern.test(id)) break;
      return { id, resource_type: need(match[1]) };
    }
    if (
      url.hostname !== "163cn.tv" ||
      hop === 3 ||
      !/^\/[A-Za-z0-9_-]{1,128}\/?$/.test(url.pathname)
    )
      break;
    url.search = "";
    url.hash = "";
    const response = await fetch(url, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
      redirect: "manual",
      headers: new Headers(),
    });
    await response.body?.cancel();
    const next = response.headers.get("Location");
    if (!next || ![301, 302, 303, 307, 308].includes(response.status)) break;
    url = new URL(next, url);
  }
  throw new MusicError("INVALID_ARGUMENTS");
}
export const get_catalog_entity: MusicHandlers["get_catalog_entity"] = async (
  a,
  c,
) => {
  if (a.view === "resolve_link")
    return {
      ...meta("local"),
      ...(await resolve(need(a.link), c.signal)),
      items: [],
      next_offset: null,
    };
  const id = need(a.id),
    endpoint = (
      {
        artist: "artist",
        artist_songs: "artistSongs",
        artist_albums: "artistAlbums",
        album: "album",
        podcast: "podcast",
        podcast_programs: "programs",
        podcast_episode: "episode",
        mv: "mv",
      } as const
    )[a.view];
  const d = obj(
    await c.anon.request(
      endpoint,
      {
        id,
        ...bounds(a),
        ...(endpoint === "programs"
          ? { radioId: id }
          : endpoint === "mv"
            ? { mvid: id }
            : endpoint === "artistSongs"
              ? { order: "hot" }
              : {}),
      },
      c.signal,
    ),
  );
  const base = meta("anon");
  if (endpoint === "album") {
    const result = slice(arr(d.songs), a);
    return {
      ...base,
      entity: entity(d.album),
      ...result,
      items: result.items.map(card),
    };
  }
  if (["artistSongs", "artistAlbums", "programs"].includes(endpoint))
    return {
      ...base,
      ...page(d, d.songs ?? d.hotAlbums ?? d.programs, a, d.total),
    };
  return {
    ...base,
    entity: entity(
      d.artist ?? obj(d.data).artist ?? d.djRadio ?? d.program ?? d.data,
    ),
    items: [],
    next_offset: null,
  };
};
export const list_comments: MusicHandlers["list_comments"] = async (a, c) => {
  const threadId = thread(a.resource_type, a.id),
    scope = [threadId, a.view, a.parent_id].join("/");
  const cursor = a.cursor
    ? decodeCursor(
        a.cursor,
        z.strictObject({
          scope: z.literal(scope),
          value: z.string().min(1).max(128),
          offset: z.int().min(0).max(100000),
        }),
      )
    : { value: "-1", offset: 0 };
  const limit = a.limit ?? 20;
  const d = obj(
    await c.anon.request(
      a.view,
      a.view === "comments"
        ? {
            threadId,
            cursor: cursor.value,
            offset: cursor.offset,
            pageSize: limit,
            orderType: 3,
            showInner: true,
          }
        : {
            threadId,
            parentCommentId: need(a.parent_id),
            time: cursor.value,
            limit,
          },
      c.signal,
    ),
  );
  const data = obj(d.data),
    items = arr(data.comments)
      .slice(0, limit)
      .map((v) => {
        const x = obj(v);
        return {
          id: rid(x.commentId),
          content: str(x.content, 400),
          author: str(obj(x.user).nickname) || null,
          time_ms: int(x.time),
          likes: int(x.likedCount),
        };
      });
  const value = data.cursor ?? items.at(-1)?.time_ms;
  return {
    ...meta("anon"),
    items,
    next_cursor:
      (data.hasMore ?? data.more) && items.length
        ? encodeCursor({
            scope,
            value: z
              .union([z.string().min(1).max(128), z.int()])
              .transform(String)
              .parse(value),
            offset: cursor.offset + items.length,
          })
        : null,
  };
};
