import { jsonBytes } from "../../../shared/search-budget";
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
  array,
  optionalId,
  profile,
  podcastStatus,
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
  trimSummaries,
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
          encodeType: a.quality === "vivid" ? "mp3" : "flac",
          ...(a.immerse_type
            ? { immerseType: a.immerse_type }
            : a.quality === "sky"
              ? { immerseType: "c51" }
              : {}),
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
          sr: int(x?.sr),
          gain: typeof x?.gain === "number" ? x.gain : null,
          peak: typeof x?.peak === "number" ? x.peak : null,
          code: int(x?.code),
          payed: int(x?.payed),
          encode_type: str(x?.encodeType) || null,
          url_source: int(x?.urlSource) ?? (str(x?.urlSource, 32) || null),
          listen_type: int(obj(x?.freeTrialPrivilege).listenType),
          play_reason:
            int(obj(x?.freeTrialPrivilege).playReason) ??
            (str(obj(x?.freeTrialPrivilege).playReason) || null),
          actual_quality: str(x?.level) || null,
          br: int(x?.br),
          type: str(x?.type) || null,
          time: int(x?.time),
          cannot_listen_reason: int(
            obj(x?.freeTrialPrivilege).cannotListenReason,
          ),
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
  if (a.view === "quality_specs") {
    const d = obj(
      obj(await c.anon.request("qualitySpecs", { songId: id }, c.signal)).data,
    );
    if (rid(d.songId) !== id) throw new MusicError("INVALID_RESPONSE");
    const specs = [
      "l",
      "m",
      "h",
      "sq",
      "hr",
      "db",
      "jm",
      "je",
      "sk",
      "sks",
      "vi",
      "vis",
    ].flatMap((level) => {
      const value = d[level];
      return (
        value == null
          ? []
          : level === "sks" || level === "vis"
            ? arr(value)
            : [value]
      ).map((v) => {
        const x = obj(v);
        return {
          level,
          br: int(x.br),
          fid: int(x.fid) ?? optionalId(x.fid) ?? null,
          size: int(x.size),
          vd: typeof x.vd === "number" ? x.vd : null,
          sr: int(x.sr),
          it: str(x.it, 12) || null,
        };
      });
    });
    return { ...meta("anon"), specs };
  }
  if (a.view === "lyrics") {
    const entry = await c.publicCache.lookup(
      id,
      "lyrics",
      a.include_yrc ? "timed" : "plain",
    );
    if (entry.hit)
      return { ...meta("anon", 86400, entry.fetched_at), ...entry.value };
    const d = obj(
      await c.anon.request(
        "lyrics",
        {
          id,
          cp: false,
          lv: 0,
          tv: 0,
          rv: 0,
          kv: 0,
          ...(a.include_yrc ? { yv: 0, ytv: 0, yrv: 0 } : {}),
        },
        c.signal,
      ),
    );

    const lines = [
      "lrc",
      "tlyric",
      "romalrc",
      "klyric",
      ...(a.include_yrc ? ["yrc", "ytlrc", "yromalrc"] : []),
    ].map((k) => obj(d?.[k]).lyric);
    let remaining = 15500,
      truncated = false;
    const output = lines.map((value, index) => {
      if (typeof value !== "string" || !value) return "";
      const budget = Math.floor(
        remaining / lines.slice(index).filter(Boolean).length,
      );
      let line = str(value, 8000);
      const bytes = () => jsonBytes(line);
      while (line && bytes() > budget)
        line = str(line, Math.floor((line.length * budget) / bytes()));
      remaining -= bytes();
      truncated ||= line.length < value.length;
      return line;
    });
    const result = {
      lyrics: {
        lrc: output[0] ?? "",
        translation: output[1],
        romanization: output[2],
        klyric: output[3] || undefined,
        yrc: output[4],
        ytlrc: output[5] || undefined,
        yromalrc: output[6] || undefined,
        nolyric: typeof d?.pureMusic === "boolean" ? d.pureMusic : undefined,
        uncollected:
          typeof d?.uncollected === "boolean" ? d.uncollected : undefined,
        lyric_user: str(obj(d?.lyricUser).nickname, 64) || undefined,
        trans_user: str(obj(d?.transUser).nickname, 64) || undefined,
      },
      truncated,
    };
    await entry.fill(result);
    return { ...meta("anon", 86400), ...result };
  }
  if (a.view === "relations") {
    const extJson = JSON.stringify({
      states: { playingResource: { current: id, scene: "songWiki" } },
    });
    const d = obj(
      await c.anon.request(
        "relations",
        { extJson, positionCode: "songWikiMainPosition" },
        c.signal,
      ),
    );
    const relations = [];
    for (const block of arr(obj(d.data).blocks)) {
      const data = obj(obj(block).rnData);
      for (const [key, type] of [
        ["artists", "artist"],
        ["simSongs", "similar"],
        ["moreVersionSongs", "version"],
        ["simPlaylist", "playlist"],
      ] as const)
        for (const row of array(data[key]).slice(0, 10)) {
          const x = obj(row),
            related = optionalId(x.artistId ?? x.playlistId ?? x.id);
          if (related)
            relations.push({
              type,
              id: related,
              name: str(x.artistName ?? x.name, 80),
              ...(type === "playlist"
                ? {
                    track_count: int(x.trackCount) ?? undefined,
                    play_count: int(x.playCount) ?? undefined,
                  }
                : {}),
              ...(type === "version"
                ? {
                    artists: array(x.artistNames)
                      .slice(0, 4)
                      .map((n) => str(n, 32)),
                  }
                : {}),
            });
        }
    }
    return { ...meta("anon"), relations };
  }
  if (a.view === "covers") {
    const detail = obj(
      await c.anon.request("tracks", { c: JSON.stringify([{ id }]) }, c.signal),
    );
    const song = obj(arr(detail.songs).find((x) => String(obj(x).id) === id));
    const title = str(obj(song.originSongSimpleData).name) || str(song.name);
    if (!title) throw new MusicError("NOT_FOUND");
    const original = rid(obj(song.originSongSimpleData).songId ?? id);
    const d = obj(
      await c.anon.request(
        "search",
        { type: 1, s: title, offset: 0, limit: 50, total: true },
        c.signal,
      ),
    );
    const items = arr(obj(d.result).songs ?? [])
      .map(obj)
      .filter(
        (x) =>
          x.originCoverType === 2 &&
          String(x.id) !== id &&
          String(obj(x.originSongSimpleData).songId) === original,
      )
      .slice(0, 20)
      .map(card);
    const origin = obj(song.originSongSimpleData);
    const source = card(
      origin.songId ? { ...origin, album: origin.albumMeta } : song,
    );
    return {
      ...meta("anon"),
      items,
      original: {
        id: source.id,
        name: source.name,
        artists: source.artists,
        album_id: source.album_id,
        album: source.album,
      },
    };
  }
  if (a.view === "similar") {
    const d = obj(
      await c.anon.request(
        "similar",
        { songid: id, limit: 20, offset: 0 },
        c.signal,
      ),
    );
    return { ...meta("anon"), items: arr(d.songs).slice(0, 20).map(card) };
  }
  const d = obj(await c.anon.request("wiki", { songId: id }, c.signal));
  const blocks = arr(obj(d.data).blocks);
  const sections: Record<string, string> = {
    SONG_PLAY_ABOUT_SONG_BASIC: "",
    SONG_PLAY_ABOUT_SIMILAR_SONG: "相似歌曲",
    SONG_PLAY_ABOUT_RELATED_PLAYLIST: "相关歌单",
  };
  const title = (x: unknown) => str(obj(obj(obj(x).uiElement).mainTitle).title);
  const relations = [];
  for (const block of blocks)
    for (const creative of array(obj(block).creatives))
      for (const resource of array(obj(creative).resources)) {
        const x = obj(resource),
          id = optionalId(x.resourceId);
        if (
          id &&
          (x.resourceType === "SONG" || x.resourceType === "PLAYLIST") &&
          relations.length < 30
        )
          relations.push({
            id,
            type:
              x.resourceType === "SONG"
                ? ("similar" as const)
                : ("playlist" as const),
            name: str(title(x), 80),
          });
      }
  const summary = blocks
    .flatMap((v) => {
      const block = obj(v),
        code = str(block.code);
      if (!Object.hasOwn(sections, code)) return [];
      return array(block.creatives).map((x) => {
        const ui = obj(obj(x).uiElement);
        const values = [
          ...arr(obj(x).resources ?? []).map(title),
          ...arr(ui.textLinks ?? []).map((link) => str(obj(link).text)),
        ].filter(Boolean);
        return values.length
          ? [title(x) || sections[code], values.slice(0, 12).join("、")]
              .filter(Boolean)
              .join("：")
          : "";
      });
    })
    .filter(Boolean)
    .join("\n");
  if (!summary && !relations.length) throw new MusicError("NOT_FOUND");
  let excerpt = str(summary, 4000);
  while (excerpt && jsonBytes({ relations, summary: excerpt }) > 16000)
    excerpt = str(excerpt, Math.floor(excerpt.length * 0.9));
  return {
    ...meta("anon"),
    relations,
    summary: excerpt,
    truncated: summary.length > excerpt.length,
  };
};
async function resolve(link: string, signal: AbortSignal) {
  const raw = link.match(/https?:\/\/[^\s，。！？、；“”‘’<>【】（）()]+/i)?.[0];
  if (!raw || !URL.canParse(raw)) throw new MusicError("INVALID_ARGUMENTS");
  let url = new URL(raw);
  for (let hop = 0; hop <= 3; hop++) {
    if (url.protocol === "http:") url.protocol = "https:";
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
        /^\/(?:m\/)?(?:share\/)?(song|playlist|album|artist|mv|djradio|radio|program|user\/home)(?:\/(\d+))?\/?$/.exec(
          url.pathname,
        );
      if (!match) break;
      const id = url.searchParams.get("id") ?? match[2];
      if (!id || !resourceIdPattern.test(id)) break;
      return {
        id,
        resource_type:
          match[1] === "user/home"
            ? "user"
            : match[1] === "radio"
              ? "djradio"
              : need(match[1]),
      };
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
  const id = need(a.id);
  if (a.view === "artist_intro") {
    const d = obj(await c.anon.request("artistBio", { id }, c.signal));
    const introduction = [
      str(d.briefDesc, 1000),
      ...arr(d.introduction).map((v) =>
        [str(obj(v).ti), str(obj(v).txt, 4000)].join("\n"),
      ),
    ]
      .filter(Boolean)
      .join("\n");
    return {
      ...meta("anon"),
      items: [],
      next_offset: null,
      id,
      introduction: str(introduction, 4000),
    };
  }
  if (a.view === "voice_lyric") {
    const url = obj(
      obj(await c.anon.request("voiceLyric", { programId: id }, c.signal)).data,
    ).lyricUrl;
    return {
      ...meta("anon"),
      items: [],
      next_offset: null,
      id,
      lyric_url:
        typeof url === "string" &&
        /^https?:\/\/[\w.-]+\.music\.126\.net\//i.test(url)
          ? url
          : null,
    };
  }
  if (a.view === "mv_playback_url") {
    if (!neteasePlaybackEnabled) throw new MusicError("PLAYBACK_DISABLED");
    const x = obj(
      obj(
        await user(c).api.request(
          "mvPlayback",
          { id, r: a.r ?? 1080 },
          c.signal,
        ),
      ).data,
    );
    if (rid(x.id) !== id) throw new MusicError("INVALID_RESPONSE");
    return {
      ...meta("user"),
      items: [],
      next_offset: null,
      playback: {
        id,
        url:
          x.code === 200 &&
          typeof x.url === "string" &&
          /^https?:\/\//.test(x.url)
            ? x.url
            : null,
        code: int(x.code),
        resolution: int(x.r),
        expires_in_sec: int(x.expi),
      },
    };
  }
  if (a.view === "user") {
    const d = obj(await c.anon.request("publicUser", { id }, c.signal)),
      p = obj(d.profile);
    if (rid(p.userId) !== id) throw new MusicError("INVALID_RESPONSE");
    return {
      ...meta("anon"),
      entity: { id, name: str(p.nickname), ...profile(d) },
      items: [],
      next_offset: null,
    };
  }
  const endpoint = (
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
        ...(endpoint === "artist" ? {} : bounds(a)),
        ...(endpoint === "artistAlbums" ? { total: true } : {}),
        ...(endpoint === "programs"
          ? { radioId: id, ...(a.asc === undefined ? {} : { asc: a.asc }) }
          : endpoint === "mv"
            ? { mvid: id }
            : endpoint === "artistSongs"
              ? { order: a.order ?? "hot" }
              : {}),
      },
      c.signal,
    ),
  );
  const base = meta("anon");
  if (endpoint === "artist") {
    const artist = entity(d.artist);
    if (artist.id !== id) throw new MusicError("INVALID_RESPONSE");
    return {
      ...base,
      entity: {
        ...artist,
        certification: str(obj(d.identify).imageDesc) || null,
        artist_uid: optionalId(obj(d.user).userId),
      },
      items: [],
      next_offset: null,
    };
  }
  if (endpoint === "album") {
    const result = slice(arr(d.songs).map(card), a);
    return {
      ...base,
      entity: {
        ...entity(d.album),
        sub_type: str(obj(d.album).subType) || null,
        paid:
          typeof obj(d.album).paid === "boolean"
            ? Boolean(obj(d.album).paid)
            : undefined,
      },
      ...result,
    };
  }
  if (["artistSongs", "artistAlbums", "programs"].includes(endpoint))
    return {
      ...base,
      ...page(d, d.songs ?? d.hotAlbums ?? d.programs, a, d.total),
    };
  return {
    ...base,
    entity: {
      ...(endpoint === "episode"
        ? {
            podcast_id: optionalId(obj(obj(d.program).radio).id),
            podcast_name: str(obj(obj(d.program).radio).name) || null,
          }
        : endpoint === "podcast"
          ? podcastStatus(obj(d.djRadio))
          : {}),
      ...entity({
        ...obj(d.djRadio ?? d.program ?? d.data),
        ...(typeof d.subed === "boolean" ? { subed: d.subed } : {}),
      }),
    },
    items: [],
    next_offset: null,
  };
};
export const list_comments: MusicHandlers["list_comments"] = async (a, c) => {
  const threadId = thread(a.resource_type, a.id),
    scope = [threadId, a.view, a.parent_id, a.sort ?? "latest"].join("/");
  const cursor = a.cursor
    ? decodeCursor(
        a.cursor,
        z.strictObject({
          scope: z.literal(scope),
          sortType: z.int().min(1).max(3),
          value: z.string().min(1).max(128),
          page: z.int().min(1).max(100000),
        }),
      )
    : {
        value: a.view === "comments" ? "0" : "-1",
        page: 1,
        sortType: { recommended: 1, hot: 2, latest: 3 }[a.sort ?? "latest"],
      };
  const limit = a.limit ?? 20;
  const d = obj(
    await c.anon.request(
      a.view,
      a.view === "comments"
        ? {
            threadId,
            cursor: cursor.value,
            pageNo: cursor.page,
            pageSize: limit,
            sortType: cursor.sortType,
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
        const x = obj(v),
          reply = obj(array(x.beReplied)[0]);
        return {
          id: rid(x.commentId),
          content: str(x.content, 1000),
          author: str(obj(x.user).nickname, 48) || null,
          author_id: optionalId(obj(x.user).userId) ?? null,
          reply_count: int(obj(x.showFloorComment).replyCount ?? x.replyCount),
          ...(reply.beRepliedCommentId != null
            ? {
                be_replied: {
                  id: optionalId(reply.beRepliedCommentId) ?? null,
                  author: str(obj(reply.user).nickname, 32) || null,
                  content: str(reply.content, 60),
                },
              }
            : {}),
          time_ms: int(x.time),
          likes: int(x.likedCount),
        };
      });
  // 游客请求推荐时可能收到热评游标，续页须跟随实际排序。
  const sortType =
    data.sortType === 1 || data.sortType === 2 || data.sortType === 3
      ? data.sortType
      : cursor.sortType;
  trimSummaries(items, "content");
  const value =
    a.view === "comments" ? data.cursor : (data.time ?? items.at(-1)?.time_ms);
  return {
    ...meta("anon"),
    items,
    total_count: int(data.totalCount),
    actual_sort:
      a.view === "comments"
        ? (["recommended", "hot", "latest"] as const)[sortType - 1]
        : undefined,
    next_cursor:
      (data.hasMore ?? data.more) &&
      items.length &&
      value != null &&
      String(value) !== "-1" &&
      String(value) !== cursor.value &&
      cursor.page < 100000
        ? encodeCursor({
            scope,
            sortType,
            value: z
              .union([z.string().min(1).max(128), z.int()])
              .transform(String)
              .parse(value),
            page: cursor.page + 1,
          })
        : null,
  };
};
