import { MusicError } from "../errors";
import type { MusicHandlers } from "../tools";
import type { NeteaseContext } from "../ports";
import {
  arr,
  array,
  profile,
  optionalId,
  podcastStatus,
  obj,
  rid,
  int,
  card,
  meta,
  user,
  need,
  slice,
  bounds,
  compactPage,
  page,
  str,
} from "./common";
import { tracks } from "./playlist";

async function library(c: NeteaseContext) {
  const u = user(c),
    d = obj(
      await u.api.request(
        "library",
        { uid: u.id, offset: 0, limit: 1000, includeVideo: true },
        c.signal,
      ),
    );
  const rows = arr(d.playlist),
    liked = rows
      .map(obj)
      .find(
        (x) =>
          x.specialType === 5 &&
          rid(x.userId ?? obj(x.creator).userId) === u.id,
      );
  const owners = rows.map((v) =>
    optionalId(obj(v).userId ?? obj(obj(v).creator).userId),
  );
  const complete = !d.more && owners.every(Boolean);
  const created = owners.filter((id) => id === u.id).length;
  return {
    created_playlist_count: complete ? created : null,
    subscribed_playlist_count: complete ? rows.length - created : null,
    liked_playlist_id: liked ? rid(liked.id) : null,
    liked_count: int(liked?.trackCount),
    playlist_count: d.more ? null : rows.length,
  };
}
export const get_account_status: MusicHandlers["get_account_status"] = async (
  a,
  c,
) => {
  const base = {
    connect_url: "https://mcp.isok.dev/servers/netease-music",
    session_status: c.sessionStatus,
  };
  if (!c.user)
    return {
      ...base,
      ...meta("local"),
      ...(await c.binding?.()),
      connected: false,
      created_playlist_count: null,
      subscribed_playlist_count: null,
      vip_type: null,
      liked_playlist_id: null,
      playlist_count: null,
      liked_count: null,
      snapshots: [],
    };
  const u = c.user;
  const extra = async () => {
    const [detail, level, counts, vip] = await Promise.all([
      u.api.request("myProfile", { id: u.id }, c.signal),
      u.api.request("level", {}, c.signal),
      u.api.request("subcount", {}, c.signal),
      u.api.request("vip", { userId: u.id }, c.signal),
    ]);
    const l = obj(obj(level).data),
      s = obj(counts),
      v = obj(obj(vip).data);
    const visibility = obj(obj(detail).profile).peopleCanSeeMyPlayRecord;
    return {
      ...profile(obj(detail)),
      red_vip_level: int(v.redVipLevel),
      vip_expires_at: int(obj(v.associator).expireTime),
      svip_expires_at: int(obj(v.redplus).expireTime),
      music_package_expires_at: int(obj(v.musicPackage).expireTime),
      public_play_record:
        typeof visibility === "boolean" ? visibility : undefined,
      level_progress: {
        progress: typeof l.progress === "number" ? l.progress : null,
        plays: int(l.nowPlayCount),
        required_plays: int(l.nextPlayCount),
        login_days: int(l.nowLoginCount),
        required_days: int(l.nextLoginCount),
      },
      subscriptions: {
        created_podcasts: int(s.createDjRadioCount),
        artists: int(s.artistCount),
        podcasts: int(s.djRadioCount),
        mvs: int(s.mvCount),
        programs: int(s.programCount),
      },
    };
  };
  const status = await u.status(!!a.verify_account);
  return {
    ...base,
    ...meta("user"),
    connected: true,
    ...status,
    ...(await c.binding?.()),
    ...(a.include_profile ? await extra() : {}),
    ...(await library(c)),
    snapshots: await c.user.snapshots.list(),
  };
};
function byteCount(v: unknown) {
  return int(typeof v === "string" && /^\d+$/.test(v) ? Number(v) : v);
}
export const list_library: MusicHandlers["list_library"] = async (a, c) => {
  if (a.view === "playlists" && a.uid) {
    const d = obj(
      await c.anon.request(
        "publicPlaylists",
        { uid: a.uid, ...bounds(a) },
        c.signal,
      ),
    );
    return { ...meta("anon"), ...page(d, d.playlist, a) };
  }
  const u = user(c),
    base = meta("user");
  if (a.view === "liked_tracks") {
    const { liked_playlist_id } = await library(c);
    if (!liked_playlist_id) return { ...base, items: [], next_offset: null };
    const { items, next_offset, total_count, freshness } = await tracks(
      c,
      { ...a, view: "tracks", private: true, playlist_id: liked_playlist_id },
      true,
    );
    return { ...base, items, next_offset, total_count, freshness };
  }
  if (a.view === "check_liked") {
    const ids = need(a.track_ids),
      data = obj(
        await u.api.request(
          "checkLiked",
          { trackIds: JSON.stringify(ids) },
          c.signal,
        ),
      );
    const set = new Set(arr(data.ids ?? data.data).map(rid));
    return {
      ...base,
      items: ids.map((id) => ({ id, name: "", liked: set.has(id) })),
      next_offset: null,
    };
  }
  if (a.view === "followers") {
    // The upstream ignores offset and may report more=false even on a full page.
    const { offset, limit } = bounds(a),
      end = Math.min(offset + limit, 1000);
    if (offset >= 1000) throw new MusicError("LIMIT_EXCEEDED");
    const d = obj(
      await u.api.request(
        "followers",
        {
          id: u.id,
          userId: u.id,
          time: "0",
          getcounts: "true",
          offset: 0,
          limit: end + 1,
        },
        c.signal,
      ),
    );
    const rows = arr(d.followeds),
      count = int(d.total) ?? int(d.count);
    const items = rows.slice(offset, end).map(card);
    const more =
      rows.length > end ||
      d.more === true ||
      (count !== null && count > rows.length);
    if (!items.length && more) throw new MusicError("LIMIT_EXCEEDED");
    return {
      ...base,
      ...compactPage(items, offset, more ? offset + items.length : null, count),
    };
  }
  const [endpoint, key] = (
    {
      playlists: ["library", "playlist"],
      artists: ["savedArtists", "data"],
      albums: ["savedAlbums", "data"],
      mvs: ["savedMvs", "data"],
      podcasts: ["savedPodcasts", "djRadios"],
      follows: ["follows", "follow"],
      cloud: ["cloud", "data"],
    } as const
  )[a.view];
  const d = obj(
    await u.api.request(
      endpoint,
      endpoint === "savedMvs"
        ? { ...bounds(a), total: true }
        : endpoint === "cloud"
          ? bounds(a)
          : { ...bounds(a), uid: u.id, id: u.id },
      c.signal,
    ),
  );
  const result = page(d, d[key], a, d.count);
  if (
    a.view === "mvs" &&
    result.total_count === null &&
    d.hasMore === false &&
    result.items.length &&
    result.next_offset === null
  )
    result.total_count = bounds(a).offset + result.items.length;
  if (a.view === "cloud" && a.query) {
    const query = a.query.toLowerCase();
    result.items = result.items.filter((x) =>
      [x.name, x.album, ...(x.artists ?? []), ...(x.alias ?? [])].some((v) =>
        v?.toLowerCase().includes(query),
      ),
    );
    result.total_count = null;
  }
  if (a.view === "playlists")
    for (const [i, item] of result.items.entries()) {
      const owner =
        optionalId(obj(array(d.playlist)[i]).userId) ?? item.creator_id;
      if (owner) {
        item.creator_id = owner;
        item.subscribed = owner !== u.id;
      }
    }
  return {
    ...base,
    ...result,
    ...(a.view === "podcasts"
      ? {
          podcast_updates: array(d.djRadios)
            .slice(0, result.items.length)
            .map((x) => ({ id: rid(obj(x).id), ...podcastStatus(obj(x)) })),
        }
      : {}),
    ...(a.view === "cloud"
      ? {
          used_bytes: byteCount(d.size),
          max_bytes: byteCount(d.maxSize),
        }
      : {}),
  };
};
export const get_recommendations: MusicHandlers["get_recommendations"] = async (
  a,
  c,
) => {
  const u = user(c),
    mode = a.mode;
  if (mode === "personal_fm") {
    const d = obj(
      await u.api.request(
        "fm",
        { mode: "DEFAULT", subMode: a.sub_mode ?? "DEFAULT" },
        c.signal,
      ),
    );
    return { ...meta("user"), items: arr(d.data).slice(0, 30).map(card) };
  }
  const entry = await u.cache.lookup(
    mode,
    "daily",
    new Date(c.now() + 8 * 3600000).toISOString().slice(0, 10),
  );
  if (entry.hit)
    return {
      ...meta("user", 120, entry.fetched_at),
      items: entry.value.map((x) => ({ ...x, name: x.name ?? "" })),
    };
  const d = obj(
    await u.api.request(
      mode === "daily_tracks" ? "dailyTracks" : "dailyPlaylists",
      {},
      c.signal,
    ),
  );
  const reasons = new Map(
    array(obj(d.data).recommendReasons).map((v) => [
      String(obj(v).songId),
      str(obj(v).reason),
    ]),
  );
  const items = arr(obj(d.data).dailySongs ?? d.recommend)
    .slice(0, 30)
    .map((v) => {
      const item = card(v),
        reason = reasons.get(item.id) || str(obj(v).reason);
      if (reason) item.recommend_reason = reason;
      return item;
    });
  await entry.fill(items);
  return { ...meta("user", 120), items };
};
export const get_listening_history: MusicHandlers["get_listening_history"] =
  async (a, c) => {
    const u = user(c),
      base = meta("user");
    if (a.view === "top_week" || a.view === "top_all" || a.view === "profile") {
      const week = a.view === "top_week" || a.scope === "top_week",
        d = obj(
          await u.api.request(
            "history",
            { uid: a.uid ?? u.id, type: week ? 1 : 0 },
            c.signal,
          ),
        );
      const rows = arr(week ? d.weekData : d.allData).map((v) => ({
        ...card(obj(v).song),
        play_count: int(obj(v).playCount) ?? 0,
        score: int(obj(v).score) ?? undefined,
      }));
      if (a.view !== "profile") return { ...base, ...slice(rows, a) };
      const counts = new Map<
        string,
        {
          artist_id: string | null;
          name: string;
          plays: number;
          tracks: number;
        }
      >();
      const albums = new Map<
          string,
          { id: string; name: string; plays: number }
        >(),
        years = new Map<number, number>();
      for (const row of rows) {
        if (row.album_id) {
          const album = albums.get(row.album_id) ?? {
            id: row.album_id,
            name: row.album ?? "",
            plays: 0,
          };
          album.plays += row.play_count;
          albums.set(row.album_id, album);
        }
        if (
          row.publish_time_ms &&
          row.publish_time_ms > 0 &&
          row.publish_time_ms <= Date.now()
        ) {
          const decade =
            Math.floor(new Date(row.publish_time_ms).getUTCFullYear() / 10) *
            10;
          years.set(decade, (years.get(decade) ?? 0) + row.play_count);
        }
      }
      for (const v of arr(week ? d.weekData : d.allData)) {
        const song = obj(obj(v).song);
        const seen = new Set<string>();
        for (const raw of array(song.ar ?? song.artists)) {
          const artist = obj(raw),
            name = str(artist.name, 64),
            artist_id = optionalId(artist.id) ?? null,
            key = artist_id ?? "name:" + name;
          if (!name || seen.has(key)) continue;
          seen.add(key);
          const entry = counts.get(key) ?? {
            artist_id,
            name,
            plays: 0,
            tracks: 0,
          };
          entry.plays += int(obj(v).playCount) ?? 0;
          entry.tracks++;
          counts.set(key, entry);
        }
      }
      return {
        ...base,
        items: [],
        next_offset: null,
        scope: week ? ("top_week" as const) : ("top_all" as const),
        top_albums: [...albums.values()]
          .sort((a, b) => b.plays - a.plays)
          .slice(0, 5),
        decades: [...years]
          .sort(([a], [b]) => a - b)
          .map(([decade, plays]) => ({ decade, plays })),
        sample_size: rows.length,
        total_plays: rows.reduce((sum, r) => sum + r.play_count, 0),
        top_tracks: rows
          .sort((a, b) => b.play_count - a.play_count)
          .slice(0, 5)
          .map(({ id, name, play_count }) => ({ id, name, play_count })),
        artists: [...counts.values()]
          .sort((a, b) => b.plays - a.plays)
          .slice(0, 20),
      };
    }
    const endpoint = (
      {
        recent_tracks: "recentTracks",
        recent_playlists: "recentPlaylists",
        recent_albums: "recentAlbums",
        recent_podcasts: "recentPodcasts",
      } as const
    )[a.view];
    const d = obj(await u.api.request(endpoint, { limit: 100 }, c.signal));
    const rows = arr(obj(d.data).list).map((v) => {
      const x = obj(v);
      return {
        ...card(x.data ?? { id: x.resourceId, name: str(x.resourceName) }),
        played_at: int(x.playTime),
      };
    });
    return {
      ...base,
      ...slice(rows, a),
      total_count: int(obj(d.data).total) ?? rows.length,
    };
  };
