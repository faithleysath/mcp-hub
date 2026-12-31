import { jsonBytes } from "../../../shared/search-budget";
import { MusicError } from "../errors";
import type { card as cardSchema } from "../cards";
import { z } from "zod";
import { makeFreshness, resourceId } from "../../../shared/contracts";
import type { NeteaseContext } from "../ports";
export type Row = Record<string, unknown>;
export const obj = (v: unknown): Row =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Row) : {};
export const arr = (v: unknown): unknown[] => z.array(z.unknown()).parse(v);
export const str = (v: unknown, n = 160) =>
  typeof v === "string" ? v.slice(0, n).replace(/[\uD800-\uDBFF]$/, "") : "";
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
export function optionalId(value: unknown) {
  const parsed = resourceId.safeParse(value);
  return parsed.success && parsed.data !== "0" && parsed.data !== 0
    ? String(parsed.data)
    : undefined;
}
export const array = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
export function profile(d: Row) {
  const p = obj(d.profile);
  return {
    level: int(d.level) ?? undefined,
    listen_songs: int(d.listenSongs) ?? undefined,
    create_days: int(d.createDays) ?? undefined,
    follows: int(p.follows) ?? undefined,
    followers: int(p.followeds) ?? undefined,
    signature: str(p.signature) || undefined,
  };
}
type Card = z.output<typeof cardSchema>;
export function card(v: unknown): Card {
  const x = obj(v),
    song = obj(x.simpleSong),
    album = obj(x.al ?? song.al ?? x.album),
    info = obj(x.info),
    creator = obj(x.creator ?? x.dj),
    main = obj(x.mainSong),
    origin = obj(x.originSongSimpleData),
    priv = obj(x.privilege);
  const artists = array(x.ar ?? x.artists ?? song.ar)
    .slice(0, 8)
    .map(obj);
  if (!artists.length && (x.artist || x.artistName))
    artists.push(
      typeof x.artist === "object"
        ? obj(x.artist)
        : { name: x.artistName ?? x.artist, id: x.artistId },
    );
  const item: Card = {
    id: rid(x.id ?? x.userId ?? x.songId ?? x.tagId),
    name: str(x.name ?? x.nickname ?? x.songName ?? x.tagName),
  };
  const ids = artists.flatMap((a) => optionalId(a.id) ?? []);
  if (artists.length) item.artists = artists.map((a) => str(a.name, 64));
  if (ids.length) item.artist_ids = ids;
  const aliases = [...array(x.alia ?? x.alias), ...array(x.tns)]
    .slice(0, 3)
    .map((v) => str(v, 48))
    .filter(Boolean);
  if (aliases.length) item.alias = aliases;
  const cover = str(
    x.coverImgUrl ??
      x.picUrl ??
      x.coverUrl ??
      (typeof x.cover === "string" ? x.cover : album.picUrl),
    512,
  );
  if (/^https?:\/\//.test(cover)) item.cover_url = cover;
  const description = str(x.description ?? x.briefDesc ?? x.desc, 80);
  if (description) item.description = description;
  const no = int(x.no),
    pop = int(x.pop),
    cd =
      typeof x.cd === "string" && /^\d+$/.test(x.cd) ? int(Number(x.cd)) : null;
  if (no !== null && no >= 0) item.no = no;
  if (pop !== null && pop >= 0 && pop <= 100) item.pop = pop;
  if (cd !== null && cd > 0) item.cd = cd;
  const numbers = {
    duration_ms: x.dt ?? x.duration ?? main.duration ?? song.dt,
    track_count:
      x.trackCount ??
      x.musicSize ??
      (x.artist || x.artists ? x.size : undefined),
    album_count: x.albumSize,
    mv_count: x.mvSize,
    fee: x.fee ?? priv.fee,
    origin_cover_type: x.originCoverType,
    publish_time_ms: x.publishTime,
    play_count: x.playCount ?? x.playcount ?? x.listenerCount,
    subscribed_count: x.subscribedCount ?? x.subCount,
    comment_count: x.commentCount ?? info.commentCount,
    share_count: x.shareCount ?? info.shareCount,
    liked_count: x.likedCount ?? info.likedCount,
    update_time: x.updateTime,
    created_at: x.createTime,
    special_type: x.specialType,
    program_count: x.programCount,
    serial_number: x.serialNum,
    file_size: x.fileSize,
    bitrate: x.bitrate,
    upload_time: x.addTime,
    follows: x.follows,
    followers: x.followeds,
  };
  for (const [key, value] of Object.entries(numbers))
    if (int(value) !== null) Object.assign(item, { [key]: value });
  const strings = {
    origin_song_name: origin.name,
    album: album.name ?? x.album,
    company: x.company,
    album_type: x.artist || x.artists ? x.type : undefined,
    category: x.category,
    creator_name: creator.nickname,
    update_frequency: x.updateFrequency,
    publish_date: typeof x.publishTime === "string" ? x.publishTime : undefined,
    copywriter: x.copywriter,
    file_name: x.fileName,
    match_type: x.matchType,
    matched_song_name: x.matchType === "unmatched" ? undefined : song.name,
    signature: x.signature,
    lyric_match: array(x.lyrics)
      .slice(0, 2)
      .map((v) => (typeof v === "string" ? v.replace(/<[^>]+>/g, "") : ""))
      .join(" "),
  };
  for (const [key, value] of Object.entries(strings))
    if (str(value))
      Object.assign(item, {
        [key]: str(value, key === "lyric_match" ? 60 : 160),
      });
  const links = {
    origin_song_id: origin.songId,
    album_id: album.id,
    mv_id: x.mv ?? x.mvid,
    creator_id: creator.userId ?? (x.trackCount != null ? x.userId : undefined),
    main_song_id: main.id,
    matched_song_id: x.matchType === "unmatched" ? undefined : song.id,
  };
  for (const [key, value] of Object.entries(links))
    if (optionalId(value)) Object.assign(item, { [key]: String(value) });
  if (x.privacy === 0 || x.privacy === 10)
    item.privacy = x.privacy === 10 ? "private" : "public";
  const subscribed = x.subscribed ?? x.subed;
  if (typeof subscribed === "boolean") item.subscribed = subscribed;
  if (typeof x.liked === "boolean") item.liked = x.liked;
  if (Array.isArray(x.tags))
    item.tags = x.tags.slice(0, 10).map((v) => str(v, 24));
  if (Array.isArray(x.brs))
    item.resolutions = x.brs.flatMap((v) => int(obj(v).br) ?? []);
  if (item.update_frequency && Array.isArray(x.tracks))
    item.preview = x.tracks
      .slice(0, 3)
      .map((v) =>
        [str(obj(v).first, 40), str(obj(v).second, 32)]
          .filter(Boolean)
          .join(" · "),
      );
  if (Object.keys(priv).length) {
    const pl = int(priv.pl),
      status = int(priv.st),
      fl = int(priv.fl),
      trial = obj(priv.freeTrialPrivilege);
    item.privileges = {
      payed: int(priv.payed) ?? undefined,
      cs: typeof priv.cs === "boolean" ? priv.cs : undefined,
      fl: fl !== null && fl >= 0 ? fl : undefined,
      listen_type: int(trial.listenType) ?? undefined,
      download_bitrate: int(priv.dl) ?? undefined,
      download_quality: str(priv.downloadMaxBrLevel) || undefined,
      max_quality: str(priv.maxBrLevel) || undefined,
      play_quality: str(priv.playMaxBrLevel) || undefined,
      status: status ?? undefined,
      playable: pl === null ? undefined : pl > 0 && (status ?? 0) >= 0,
      cannot_listen_reason: int(trial.cannotListenReason) ?? undefined,
    };
  }
  return item;
}
export function podcastStatus(x: Row) {
  return {
    category_id: optionalId(x.categoryId),
    last_program_name: str(x.lastProgramName, 64) || null,
    last_program_at: int(x.lastProgramCreateTime),
    new_program_count: int(x.newProgramCount),
    finished: typeof x.finished === "boolean" ? x.finished : undefined,
  };
}
export const entity = (v: unknown) => ({
  ...card(v),
  description: str(obj(v).description ?? obj(v).briefDesc ?? obj(v).desc, 1000),
});
type Page = { limit?: number | undefined; offset?: number | undefined };
export const bounds = ({ limit = 20, offset = 0 }: Page) => ({ limit, offset });
export function compactPage<T>(
  items: T[],
  offset: number,
  next_offset: number | null,
  total_count: number | null,
) {
  let bytes = 2;
  for (const [i, item] of items.entries()) {
    bytes += jsonBytes(item) + 1;
    if (i && bytes > 14500)
      return { items: items.slice(0, i), next_offset: offset + i, total_count };
  }
  return { items, next_offset, total_count };
}
export function slice<T>(items: T[], args: Page) {
  const { offset, limit } = bounds(args),
    end = offset + limit;
  return compactPage(
    items.slice(offset, end),
    offset,
    end < items.length ? end : null,
    items.length,
  );
}
export function page(data: Row, v: unknown, args: Page, total?: unknown) {
  const items = arr(v),
    { limit, offset } = bounds(args),
    end = offset + limit;
  const count = int(total) ?? int(data.total) ?? int(data.count);
  const more =
    data.more ??
    data.hasMore ??
    (count !== null ? count > end : items.length >= limit);
  return compactPage(
    items.slice(0, limit).map(card),
    offset,
    items.length && more ? end : null,
    count,
  );
}
export function trimSummaries<K extends string>(
  items: Record<K, string>[],
  key: K,
) {
  const size = () => jsonBytes(items);
  while (size() > 16000 && items.some((x) => x[key].length)) {
    const ratio = Math.min(0.9, 15000 / size());
    for (const x of items)
      x[key] = str(x[key], Math.floor(x[key].length * ratio));
  }
}
export const thread = (
  type: "track" | "playlist" | "album" | "mv" | "episode" | "event",
  id: string,
) =>
  ({
    track: "R_SO_4_",
    playlist: "A_PL_0_",
    album: "R_AL_3_",
    mv: "R_MV_5_",
    episode: "A_DJ_1_",
    event: "",
  })[type] + id;
