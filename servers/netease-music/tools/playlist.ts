import { interpret } from "../../../shared/drift";
import { endpoints } from "../protocol/endpoints";
import { MusicError } from "../errors";
import { createHash } from "node:crypto";
import type { NeteaseContext } from "../ports";
import type { MusicHandlers } from "../tools";
import {
  obj,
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
    const rows = (await trackDetails(c, part)).map(card);
    await cache.storeCards(rows);
    out.push(...rows);
  }
  return {
    items: out,
    at: cached.length ? Math.min(...cached.map((x) => x.at)) : undefined,
  };
}
export async function trackDetails(c: NeteaseContext, ids: string[]) {
  const raw = await c.anon.request(
    "tracks",
    { c: JSON.stringify(ids.map((id) => ({ id }))) },
    c.signal,
  );
  const contract = endpoints.tracks.contract;
  return interpret(
    c.anon.observe,
    "tracks",
    contract.wire,
    raw,
    () => contract.decode(raw, ids),
    (rows) => !rows.length,
  );
}
function privateDetail(c: NeteaseContext, id: string, signal: AbortSignal) {
  return user(c).api.request(
    "privatePlaylist",
    { id, n: 100000, s: 0 },
    signal,
  );
}
export async function checkOwner(
  c: NeteaseContext,
  id: string,
  signal: AbortSignal,
) {
  const raw = await privateDetail(c, id, signal);
  const contract = endpoints.privatePlaylist.contract;
  if (
    interpret(
      user(c).api.observe,
      "privatePlaylist",
      contract.ownerWire,
      raw,
      () => contract.decodeOwner(raw, id),
      () => false,
    ) !== user(c).id
  )
    throw new MusicError("NOT_OWNER");
}
async function playlistResponse(
  c: NeteaseContext,
  id: string,
  personal: boolean,
  signal = c.signal,
) {
  const raw = personal
    ? await privateDetail(c, id, signal)
    : await c.anon.request("playlist", { id, n: 100000, s: 0 }, signal);
  const endpoint: "privatePlaylist" | "playlist" = personal
    ? "privatePlaylist"
    : "playlist";
  return {
    raw,
    endpoint,
    sink: personal ? user(c).api.observe : c.anon.observe,
    contract: endpoints[endpoint].contract,
  };
}
export async function playlist(
  c: NeteaseContext,
  id: string,
  personal: boolean,
  signal = c.signal,
) {
  const { raw, contract, endpoint, sink } = await playlistResponse(
    c,
    id,
    personal,
    signal,
  );
  return interpret(
    sink,
    endpoint,
    contract.wire,
    raw,
    () => contract.decode(raw, id),
    (p) => !p.rows.length,
  );
}
async function metadata(c: NeteaseContext, id: string, personal: boolean) {
  const { raw, contract, endpoint, sink } = await playlistResponse(
    c,
    id,
    personal,
  );
  return interpret(
    sink,
    endpoint,
    contract.metadataWire,
    raw,
    () => contract.decodeMetadata(raw, id),
    (p) => !p.trackCount,
  );
}
export async function owned(
  c: NeteaseContext,
  id: string,
  signal: AbortSignal,
) {
  const p = await playlist(c, id, true, signal);
  if (String(p.userId ?? p.creator?.userId) !== user(c).id)
    throw new MusicError("NOT_OWNER");
  return p;
}

async function reconcile(c: NeteaseContext, id: string) {
  const u = user(c);
  const pending = await u.snapshots.pending(id);
  if (!pending) return;
  return u.withPlaylistLock(async (signal, checkedDeadline) => {
    const p = await owned(c, id, signal);
    const ids = p.rows.map((x) => x.id);
    await u.cache.invalidate("playlist:" + id);
    await u.snapshots.reconcile(id, pending, ids, await checkedDeadline());
    return p;
  });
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
    : (fresh ?? (await playlist(c, id, personal))).rows;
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
            (await metadata(c, a.playlist_id, !!a.private)),
        ),
      ],
      next_offset: null,
    };
  if (a.view === "intelligence") {
    const { limit } = bounds(a);
    const data = await user(c).api.request(
      "intelligence",
      {
        type: "fromPlayOne",
        playlistId: a.playlist_id,
        songId: need(a.track_id),
        startMusicId: need(a.track_id),
        count: limit,
      },
      c.signal,
    );
    const contract = endpoints.intelligence.contract;
    const items = interpret(
      user(c).api.observe,
      "intelligence",
      contract.wire,
      data,
      () => contract.decode(data),
      (rows) => !rows.length,
    )
      .slice(0, limit)
      .map(({ song, recommended }) => ({
        ...card(song),
        ...(typeof recommended === "boolean" ? { recommended } : {}),
      }));
    return {
      ...meta("user"),
      items,
      next_offset: null,
    };
  }
  return tracks(c, a);
};
