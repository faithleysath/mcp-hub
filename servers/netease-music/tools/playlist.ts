import { resourceIdPattern } from "../../../shared/contracts";
import { MusicError } from "../errors";
import { createHash } from "node:crypto";
import type { NeteaseContext } from "../ports";
import type { MusicHandlers } from "../tools";
import {
  type Row,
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

function isRow(v: unknown): v is Row {
  return !!v && typeof v === "object" && !Array.isArray(v);
}
function isId(v: unknown): v is number | string {
  return typeof v === "string"
    ? resourceIdPattern.test(v)
    : typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
}
function invalid(): never {
  throw new MusicError("INVALID_RESPONSE");
}
function identity(
  raw: unknown,
  requested: string,
): Row & { userId: string | number | undefined; creator: Row | null | undefined } {
  const p = obj(raw).playlist;
  if (!isRow(p) || !isId(p.id) || String(p.id) !== requested) invalid();
  const { creator, userId } = p;
  if (
    (userId !== undefined && !isId(userId)) ||
    (creator != null &&
      (!isRow(creator) ||
        (creator.userId !== undefined && !isId(creator.userId)))) ||
    (userId !== undefined &&
      creator?.userId !== undefined &&
      String(userId) !== String(creator.userId))
  )
    invalid();
  return { ...p, creator, userId };
}
export function decodePlaylistOwner(raw: unknown, requested: string) {
  const p = identity(raw, requested);
  const owner = p.userId ?? p.creator?.userId;
  if (owner === undefined) invalid();
  return String(owner);
}
export function decodePlaylistMetadata(
  raw: unknown,
  requested: string,
): ReturnType<typeof identity> & { trackCount: number } {
  const p = identity(raw, requested);
  const { trackCount } = p;
  if (
    typeof trackCount !== "number" ||
    !Number.isSafeInteger(trackCount) ||
    trackCount < 0
  )
    invalid();
  return { ...p, trackCount };
}
function member(v: unknown) {
  if (!isRow(v) || !isId(v.id)) invalid();
  return v;
}
export function decodePlaylist(raw: unknown, requested: string) {
  const p = decodePlaylistMetadata(raw, requested);
  if (!Array.isArray(p.trackIds)) invalid();
  const rows = p.trackIds.map((value: unknown) => {
    const { id, at } = member(value);
    if (at != null && (typeof at !== "number" || !Number.isSafeInteger(at)))
      invalid();
    return { id: String(id), added_at: at ?? null };
  });
  if (
    rows.length !== p.trackCount ||
    new Set(rows.map((x) => x.id)).size !== rows.length
  )
    throw new MusicError("INCOMPLETE_PLAYLIST");
  return { ...p, rows };
}
export function decodeTracks(raw: unknown, ids: readonly string[]) {
  const { songs, privileges } = obj(raw);
  if (
    !Array.isArray(songs) ||
    (privileges != null && !Array.isArray(privileges))
  )
    invalid();
  const rights = new Map<string, Row>();
  for (const v of privileges ?? []) {
    const row = member(v);
    rights.set(String(row.id), row);
  }
  const remaining = new Set(ids);
  return songs.map((value: unknown) => {
    const song = member(value),
      id = String(song.id);
    if (!remaining.delete(id)) invalid();
    return { ...song, id, privilege: rights.get(id) ?? song.privilege };
  });
}
function isInfo(v: unknown): v is Row {
  return (
    isRow(v) &&
    (v.id === undefined || isId(v.id)) &&
    (v.songId === undefined || isId(v.songId))
  );
}
export function decodeIntelligence(raw: unknown) {
  const d = obj(raw).data;
  const rows = Array.isArray(d)
    ? d
    : isRow(d) && Array.isArray(d.list)
      ? d.list
      : isRow(d) && Array.isArray(d.songs)
        ? d.songs
        : invalid();
  return rows.flatMap((row: unknown) => {
    if (row === null) return [];
    if (!isInfo(row) || (row.songInfo != null && !isInfo(row.songInfo)))
      invalid();
    const song = row.songInfo ?? row;
    const key = song.id ?? song.songId ?? row.songId ?? row.id;
    if (key === undefined && row.songInfo === null) return [];
    if (key === undefined) invalid();
    return [
      { song: { ...song, id: String(key) }, recommended: row.recommended },
    ];
  });
}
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
  return decodeTracks(raw, ids);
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
  if (decodePlaylistOwner(raw, id) !== user(c).id)
    throw new MusicError("NOT_OWNER");
}
function playlistResponse(
  c: NeteaseContext,
  id: string,
  personal: boolean,
  signal = c.signal,
) {
  return personal
    ? privateDetail(c, id, signal)
    : c.anon.request("playlist", { id, n: 100000, s: 0 }, signal);
}
export async function playlist(
  c: NeteaseContext,
  id: string,
  personal: boolean,
  signal = c.signal,
) {
  return decodePlaylist(await playlistResponse(c, id, personal, signal), id);
}
async function metadata(c: NeteaseContext, id: string, personal: boolean) {
  return decodePlaylistMetadata(await playlistResponse(c, id, personal), id);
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
    const items = decodeIntelligence(data)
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
