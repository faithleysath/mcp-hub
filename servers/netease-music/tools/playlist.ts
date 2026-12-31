import { MusicError } from "../errors";
import { createHash } from "node:crypto";
import type { NeteaseContext } from "../ports";
import type { MusicHandlers } from "../tools";
import {
  arr,
  array,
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
  compactPage,
} from "./common";
export async function songs(
  c: NeteaseContext,
  ids: string[],
  cache = c.publicCache,
) {
  const out = [];
  const cached = await cache.cards(ids);
  const known = new Set(cached.map((x) => x.item.id));
  const missing = [...new Set(ids.filter((id) => !known.has(id)))];
  out.push(...cached.map((x) => x.item));
  for (let i = 0; i < missing.length; i += 200) {
    const part = missing.slice(i, i + 200);
    const d = obj(
      await c.anon.request(
        "tracks",
        { c: JSON.stringify(part.map((id) => ({ id }))) },
        c.signal,
      ),
    );
    const rights = new Map(
      array(d.privileges).map((v) => [String(obj(v).id), v]),
    );
    const rows = arr(d.songs)
      .map((v) =>
        card({
          ...obj(v),
          privilege: rights.get(String(obj(v).id)) ?? obj(v).privilege,
        }),
      )
      .filter((x) => part.includes(x.id));
    await cache.storeCards(rows);
    out.push(...rows);
  }
  return {
    items: out,
    at: cached.length ? Math.min(...cached.map((x) => x.at)) : undefined,
  };
}
export async function playlist(
  c: NeteaseContext,
  id: string,
  personal: boolean,
  signal = c.signal,
) {
  const args = { id, n: 100000, s: 0 };
  const d = obj(
    personal
      ? await user(c).api.request("privatePlaylist", args, signal)
      : await c.anon.request("playlist", args, signal),
  );
  const p = obj(d.playlist);
  if (rid(p.id) !== id) throw new MusicError("INVALID_RESPONSE");
  return p;
}
export async function owned(
  c: NeteaseContext,
  id: string,
  signal: AbortSignal,
) {
  const p = await playlist(c, id, true, signal);
  if (rid(p.userId ?? obj(p.creator).userId) !== user(c).id)
    throw new MusicError("NOT_OWNER");
  return p;
}

async function reconcile(c: NeteaseContext, id: string) {
  const u = user(c);
  const pending = await u.snapshots.pending(id);
  if (!pending) return;
  return u.withPlaylistLock(async (signal, checkedDeadline) => {
    const p = await owned(c, id, signal);
    const ids = ordered(p).map((x) => x.id);
    await u.cache.invalidate("playlist:" + id);
    await u.snapshots.reconcile(id, pending, ids, await checkedDeadline());
    return p;
  });
}
export function ordered(p: Record<string, unknown>) {
  const rows = arr(p.trackIds).map((x) => ({
    id: rid(obj(x).id),
    added_at: int(obj(x).at),
  }));
  if (
    rows.length !== p.trackCount ||
    new Set(rows.map((x) => x.id)).size !== rows.length
  )
    throw new MusicError("INCOMPLETE_PLAYLIST");
  return rows;
}
type Selection = Parameters<MusicHandlers["get_playlist"]>[0];
export async function tracks(c: NeteaseContext, a: Selection, liked = false) {
  const id = a.playlist_id,
    personal = !!a.private,
    cache = personal ? user(c).cache : c.publicCache;
  const fresh = personal ? await reconcile(c, id) : undefined;
  const entry = fresh
    ? undefined
    : await cache.lookup("playlist:" + id, "tracks", "");
  const rows = entry?.hit
    ? entry.value
    : ordered(fresh ?? (await playlist(c, id, personal)));
  if (entry && !entry.hit) await entry.fill(rows);
  const version = createHash("sha256")
    .update(JSON.stringify(rows))
    .digest("hex");
  if (a.version && a.version !== version)
    throw new MusicError("PLAYLIST_CHANGED");
  const filtered = rows.filter(
    (x) =>
      (a.since === undefined ||
        (x.added_at != null && x.added_at >= a.since)) &&
      (a.before === undefined || (x.added_at != null && x.added_at < a.before)),
  );
  const query = a.query?.toLowerCase(),
    window = slice(filtered, a),
    selected = query ? filtered : window.items;
  const details = new Map(
    (
      await songs(
        c,
        selected.map((x) => x.id),
        cache,
      )
    ).items.map((x) => [x.id, x]),
  );
  const items = selected.map((x) => ({
    ...details.get(x.id),
    id: x.id,
    name: details.get(x.id)?.name ?? "",
    added_at: x.added_at ?? null,
    ...(liked ? { liked_at: x.added_at ?? null } : {}),
  }));
  const result = query
    ? slice(
        items.filter((x) =>
          [x.name, x.album, ...(x.artists ?? []), ...(x.alias ?? [])]
            .join(" ")
            .toLowerCase()
            .includes(query),
        ),
        a,
      )
    : compactPage(items, a.offset ?? 0, window.next_offset, filtered.length);
  return {
    ...meta(
      personal ? "user" : "anon",
      300,
      entry?.hit ? entry.fetched_at : undefined,
    ),
    ...result,
    version,
  };
}
export const get_playlist: MusicHandlers["get_playlist"] = async (a, c) => {
  if (a.view === "dynamic") {
    const d = obj(
      await c.anon.request("playlistDynamic", { id: a.playlist_id }, c.signal),
    );
    return {
      ...meta("anon"),
      items: [
        card({
          id: a.playlist_id,
          playCount: d.playCount,
          shareCount: d.shareCount,
          commentCount: d.commentCount,
          subscribedCount: d.bookedCount,
        }),
      ],
      next_offset: null,
    };
  }
  if (a.view === "detail")
    return {
      ...meta(a.private ? "user" : "anon"),
      items: [
        entity(
          (a.private ? await reconcile(c, a.playlist_id) : undefined) ??
            (await playlist(c, a.playlist_id, !!a.private)),
        ),
      ],
      next_offset: null,
    };
  if (a.view === "intelligence") {
    const { limit } = bounds(a);
    const data = obj(
      await user(c).api.request(
        "intelligence",
        {
          type: "fromPlayOne",
          playlistId: a.playlist_id,
          songId: need(a.track_id),
          startMusicId: need(a.track_id),
          count: limit,
        },
        c.signal,
      ),
    );
    const payload = obj(data.data);
    const rows = arr(
      Array.isArray(data.data) ? data.data : (payload.list ?? payload.songs),
    );
    const items = [];
    for (const row of rows) {
      const entry = obj(row);
      const song = obj(entry.songInfo ?? entry);
      const id = song.id ?? song.songId ?? entry.songId ?? entry.id;
      if (id == null && (row == null || entry.songInfo === null)) continue;
      if (id == null) throw new MusicError("INVALID_RESPONSE");
      items.push({
        ...card({ ...song, id }),
        ...(typeof entry.recommended === "boolean"
          ? { recommended: entry.recommended }
          : {}),
      });
      if (items.length === limit) break;
    }
    return {
      ...meta("user"),
      items,
      next_offset: null,
    };
  }
  return tracks(c, a);
};
