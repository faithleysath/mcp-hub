import type { MusicHandlers } from "../tools";
import type { NeteaseContext } from "../ports";
import {
  arr,
  obj,
  rid,
  int,
  card,
  meta,
  user,
  need,
  slice,
  bounds,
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
  return {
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
      connected: false,
      vip_type: null,
      liked_playlist_id: null,
      playlist_count: null,
      liked_count: null,
      snapshots: [],
    };
  const status = await c.user.status(!!a.verify_account);
  return {
    ...base,
    ...meta("user"),
    connected: true,
    ...status,
    ...(await library(c)),
    snapshots: await c.user.snapshots.list(),
  };
};
export const list_library: MusicHandlers["list_library"] = async (a, c) => {
  const u = user(c),
    base = meta("user");
  if (a.view === "liked_tracks") {
    const { liked_playlist_id } = await library(c);
    if (!liked_playlist_id) return { ...base, items: [], next_offset: null };
    const { items, next_offset, freshness } = await tracks(
      c,
      { ...a, view: "tracks", private: true, playlist_id: liked_playlist_id },
      true,
    );
    return { ...base, items, next_offset, freshness };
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
  const [endpoint, key] = (
    {
      playlists: ["library", "playlist"],
      artists: ["savedArtists", "data"],
      albums: ["savedAlbums", "data"],
      podcasts: ["savedPodcasts", "djRadios"],
      follows: ["follows", "follow"],
      cloud: ["cloud", "data"],
    } as const
  )[a.view];
  const d = obj(
    await u.api.request(
      endpoint,
      { ...bounds(a), uid: u.id, id: u.id },
      c.signal,
    ),
  );
  return { ...base, ...page(d, d[key], a, d.count) };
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
  const items = arr(obj(d.data).dailySongs ?? d.recommend)
    .slice(0, 30)
    .map(card);
  await entry.fill(items);
  return { ...meta("user", 120), items };
};
export const get_listening_history: MusicHandlers["get_listening_history"] =
  async (a, c) => {
    const u = user(c),
      base = meta("user");
    if (a.view === "top_week" || a.view === "top_all" || a.view === "profile") {
      const week = a.view === "top_week",
        d = obj(
          await u.api.request(
            "history",
            { uid: u.id, type: week ? 1 : 0 },
            c.signal,
          ),
        );
      const rows = arr(week ? d.weekData : d.allData).map((v) => ({
        ...card(obj(v).song),
        play_count: int(obj(v).playCount) ?? 0,
      }));
      if (a.view !== "profile") return { ...base, ...slice(rows, a) };
      const counts = new Map<string, number>();
      for (const row of rows)
        for (const artist of row.artists ?? [])
          counts.set(artist, (counts.get(artist) ?? 0) + 1);
      return {
        ...base,
        items: [],
        next_offset: null,
        sample_size: rows.length,
        artists: [...counts]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 20)
          .map(([name, tracks]) => ({ name, tracks })),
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
    return { ...base, ...slice(rows, a) };
  };
