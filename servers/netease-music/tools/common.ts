import { MusicError } from "../errors";
import { z } from "zod";
import { makeFreshness, resourceId } from "../../../shared/contracts";
import type { NeteaseContext } from "../ports";
export type Row = Record<string, unknown>;
export const obj = (v: unknown): Row =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Row) : {};
export const arr = (v: unknown): unknown[] => z.array(z.unknown()).parse(v);
export const str = (v: unknown, n = 160) =>
  typeof v === "string" ? v.slice(0, n) : "";
export const int = (v: unknown) =>
  typeof v === "number" && Number.isSafeInteger(v) ? v : null;
export const rid = (v: unknown) => String(resourceId.parse(v));
export const need = <T>(v: T | null | undefined) => {
  if (v == null) throw new MusicError("INVALID_ARGUMENTS");
  return v;
};
export const meta = (
  lane: "local" | "anon" | "user",
  ttl = 0,
  at?: number,
) => ({
  lane,
  stale: false,
  freshness: makeFreshness(
    ttl,
    at !== undefined,
    at === undefined ? undefined : new Date(at).toISOString(),
  ),
});
export const user = (c: NeteaseContext) => {
  if (!c.user)
    throw new MusicError(
      c.sessionStatus === "expired" ? "AUTH_EXPIRED" : "CONNECT",
    );
  return c.user;
};
export function card(v: unknown) {
  const x = obj(v),
    artist = x.ar ?? x.artists,
    album = obj(x.al ?? x.album);
  const duration = int(x.dt ?? x.duration),
    count = int(x.trackCount);
  return {
    id: rid(x.id ?? x.userId ?? x.songId ?? x.tagId),
    name: str(x.name ?? x.nickname ?? x.songName ?? x.tagName),
    ...(Array.isArray(artist)
      ? { artists: artist.slice(0, 8).map((a) => str(obj(a).name, 64)) }
      : {}),
    ...(album.name ? { album: str(album.name) } : {}),
    ...(duration !== null ? { duration_ms: duration } : {}),
    ...(count !== null ? { track_count: count } : {}),
  };
}
export const entity = (v: unknown) => ({
  ...card(v),
  description: str(obj(v).description ?? obj(v).briefDesc ?? obj(v).desc, 1000),
});
type Page = { limit?: number | undefined; offset?: number | undefined };
export const bounds = ({ limit = 20, offset = 0 }: Page) => ({ limit, offset });
export function slice<T>(items: T[], args: Page) {
  const { offset, limit } = bounds(args),
    end = offset + limit;
  return {
    items: items.slice(offset, end),
    next_offset: end < items.length ? end : null,
  };
}
export function page(data: Row, v: unknown, args: Page, total?: unknown) {
  const items = arr(v),
    { limit, offset } = bounds(args),
    end = offset + limit;
  const more =
    data.more ??
    data.hasMore ??
    (typeof total === "number" ? total > end : items.length >= limit);
  return {
    items: items.slice(0, limit).map(card),
    next_offset: items.length && more ? end : null,
  };
}
export const thread = (
  type: "track" | "playlist" | "album" | "mv" | "episode",
  id: string,
) =>
  ({
    track: "R_SO_4_",
    playlist: "A_PL_0_",
    album: "R_AL_3_",
    mv: "R_MV_5_",
    episode: "A_DJ_1_",
  })[type] + id;
