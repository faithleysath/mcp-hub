import { existsSync, readFileSync } from "node:fs";
import { z } from "zod";
import { resourceId } from "../../shared/contracts";
import type { TomatoId } from "../../servers/tomato-novel/protocol/catalog-ids";
import { tomatoVariants } from "./tomato";
import { neteaseVariants } from "./netease";
import { type Endpoint } from "../../servers/netease-music/protocol/endpoints";
export type Service = "tomato" | "netease";
export type Reason =
  | "non_vip_only"
  | "anti_logout"
  | "anti_stranger_spam"
  | "auth_primitive"
  | "upstream_restricted"
  | "unsafe_write"
  | "requires_target"
  | "recommendation"
  | "unresolved"
  | "wire_drift"
  | "circuit_broken"
  | "missing_device_context"
  | "zero_device_placeholder"
  | "fallback_not_taken"
  | "not_run";
export type Evidence =
  | { status: "live_captured" | "live_empty_only" | "live_non_vip_tier" }
  | { status: "static_from_parser"; blockedReason: Reason };
export type Variant = (
  { service: "tomato"; id: TomatoId } | { service: "netease"; id: Endpoint }
) & {
  variant: string;
  lane: string;
  effect: "read" | "write" | "auth" | "unresolved";
  path?: string;
  host?: string;
  method?: string;
  slots?: string[];
  wire?: z.ZodType;
  envelope?: z.ZodType;
  request?: z.ZodType;
  decoder?: unknown;
  channel?: "weapi" | "eapi";
  reason?: Reason;
  group?: string;
  scenario?: "acknowledged" | "confirmed" | "success";
  source?: string;
  resolution?: string;
  quirkRefs?: string[];
};
export const variants = [...tomatoVariants, ...neteaseVariants];
const counts = new Map<string, number>();
for (const { id } of variants) counts.set(id, (counts.get(id) ?? 0) + 1);
export function contractKey(v: Variant) {
  return (counts.get(v.id) ?? 0) > 1
    ? [v.id, v.variant, v.lane].join("_")
    : v.id;
}
export function grouped(v: Variant) {
  return !!v.group && !v.decoder;
}
export function fixture(v: Variant) {
  if (grouped(v))
    return (
      `tests/fixtures/${v.service}/specs/` +
      (v.service === "tomato" && v.group === "shelf" && v.variant === "web"
        ? "shelf-web"
        : v.group) +
      ".json"
    );
  return `tests/fixtures/${v.service === "tomato" ? "tomato/contracts" : "netease"}/${contractKey(v)}.json`;
}
// Tomato live verification using protocol-registered non-zero maicy/j3 devices (summary-02, summary-03).
const tomatoEvidence: Record<
  string,
  Exclude<Evidence["status"], "static_from_parser">
> = {
  "API-086": "live_captured",
  "API-102": "live_captured",
  "API-070": "live_captured",
  "API-071": "live_captured",
  "API-072": "live_captured",
  "API-073": "live_captured",
  "API-077": "live_captured",
  "API-079": "live_captured",
  "API-081": "live_captured",
  "API-085": "live_captured",
  "API-088": "live_captured",
  "API-089": "live_captured",
  "API-090": "live_captured",
  "API-092": "live_captured",
  "API-100": "live_captured",
  "API-101": "live_captured",
  "API-104": "live_captured",
  "API-105": "live_captured",
  "API-163": "live_captured",
  "API-110": "live_captured",
  "API-111": "live_captured",
  "API-113": "live_captured",
  "API-118": "live_captured",
  "API-116": "live_captured",
  "API-176": "live_captured",
  "API-123": "live_captured",
  "API-133_app_user": "live_captured",
  "API-134": "live_captured",
  "API-135": "live_captured",
  "API-137": "live_captured",
  "API-140": "live_captured",
  "API-142": "live_captured",
  "API-145": "live_captured",
  "API-164": "live_captured",
  "API-168": "live_captured",
  "API-169": "live_captured",
  "API-128": "live_captured",
  "API-129": "live_captured",
  "API-181": "live_captured",
  "API-165": "live_captured",
  "API-130": "live_captured",
  "API-175": "live_captured",
  "API-109": "live_empty_only",
  "API-112_signed_public": "live_empty_only",
  "API-115": "live_empty_only",
  "API-177": "live_empty_only",
  "API-117_signed_public": "live_empty_only",
  "API-178": "live_empty_only",
  "API-179": "live_empty_only",
  "API-170": "live_empty_only",
  "API-126": "live_empty_only",
  "API-180": "live_empty_only",
};
// Offline evidence is endpoint status only. Non-empty playlist reads come from summary-03.
const musicEvidence: Partial<
  Record<Endpoint, Exclude<Evidence["status"], "static_from_parser">>
> = {
  myProfile: "live_captured",
  library: "live_captured",
  privatePlaylist: "live_captured",
  level: "live_captured",
  subcount: "live_captured",
  vip: "live_non_vip_tier",
  savedArtists: "live_captured",
  savedAlbums: "live_captured",
  savedMvs: "live_captured",
  savedPodcasts: "live_captured",
  cloud: "live_empty_only",
  unread: "live_captured",
  checkLiked: "live_captured",
  follows: "live_empty_only",
  followers: "live_empty_only",
  history: "live_empty_only",
  recentTracks: "live_captured",
  recentPlaylists: "live_empty_only",
  recentAlbums: "live_empty_only",
  recentPodcasts: "live_empty_only",
  hot: "live_captured",
  hotDetail: "live_captured",
  suggestions: "live_captured",
  suggest: "live_captured",
  search: "live_captured",
  tracks: "live_captured",
  lyrics: "live_captured",
  charts: "live_captured",
  playlist: "live_captured",
  playlistDynamic: "live_captured",
  playlists: "live_captured",
  highQuality: "live_captured",
  artists: "live_captured",
  topArtists: "live_captured",
  artist: "live_captured",
  artistBio: "live_captured",
  artistAlbums: "live_captured",
  artistMvs: "live_captured",
  artistSongs: "live_captured",
  newAlbums: "live_captured",
  newSongs: "live_captured",
  styles: "live_captured",
  podcastCategories: "live_captured",
  podcasts: "live_captured",
  topPodcasts: "live_captured",
  topPrograms: "live_captured",
  topMvs: "live_captured",
  firstMvs: "live_captured",
  publicUser: "live_captured",
  publicPlaylists: "live_captured",
  mvs: "live_captured",
  album: "live_captured",
  mv: "live_captured",
  similarMvs: "live_captured",
  categoryPodcasts: "live_captured",
  podcast: "live_captured",
  programs: "live_captured",
  episode: "live_captured",
  comments: "live_captured",
  replies: "live_captured",
  styleHead: "live_captured",
  styleSongs: "live_captured",
  styleAlbums: "live_captured",
  styleArtists: "live_captured",
  stylePlaylists: "live_captured",
  create: "live_captured",
  rename: "live_captured",
  description: "live_captured",
  tags: "live_captured",
  removePlaylist: "live_captured",
  editTracks: "live_captured",
  like: "live_captured",
  subscribePlaylist: "live_captured",
  subscribeArtist: "live_captured",
  subscribeAlbum: "live_captured",
  subscribePodcast: "live_captured",
  unsubscribePodcast: "live_captured",
  subscribeMv: "live_captured",
};
const singleResult = new Set<TomatoId>([
  "API-088",
  "API-096",
  "API-098",
  "API-099",
  "API-100",
  "API-102",
  "API-104",
  "API-118",
  "API-119",
  "API-120",
  "API-149",
  "API-153",
  "API-154",
  "API-163",
  "API-165",
  "API-168",
  "API-169",
  "API-175",
  "API-176",
  "API-178",
]);
const musicSingleResult = new Set<Endpoint>([
  "register",
  "qrStart",
  "verify",
  "refresh",
  "myProfile",
  "publicUser",
  "level",
  "subcount",
  "vip",
  "unread",
  "playlistDynamic",
  "artist",
  "podcast",
  "episode",
  "mv",
  "qualitySpecs",
  "lyrics",
  "voiceLyric",
  "mvPlayback",
  "styleHead",
  "cloudCheck",
  "cloudInfo",
  "cloudMatch",
  "cloudDelete",
  "nosAlloc",
  "create",
]);
function caseNames(v: Variant) {
  const negative = ["rejected", "invalid"];
  if (v.id === "nosAlloc") return ["image", "audio", ...negative];
  if (v.id === "qrPoll")
    return ["expired", "waiting", "scanned", "confirmed", ...negative];
  if (v.id === "API-147")
    return ["success", "confirmed", "new", "scanned", "expired", ...negative];
  if (v.scenario) return [v.scenario, ...negative];
  if (
    (v.service === "tomato" && singleResult.has(v.id)) ||
    (v.service === "netease" && musicSingleResult.has(v.id))
  )
    return ["full", ...negative];
  return ["full", "empty", ...negative];
}
export function describe(v: Variant) {
  const { wire, envelope, decoder, request, ...meta } = v;
  const path = fixture(v);
  const file =
    v.wire && existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : [];
  const samples = grouped(v) ? file[contractKey(v)] : file;
  const names = caseNames(v);
  const cases = names.map((name, index) => ({
    name,
    state: wire ? "shaped" : "pending",
    fixture_tested: grouped(v)
      ? Boolean(samples && Object.hasOwn(samples, name))
      : Array.isArray(samples) && Object.hasOwn(samples, index),
  }));
  const status =
    v.service === "netease"
      ? musicEvidence[v.id]
      : tomatoEvidence[contractKey(v)];
  const evidence: Evidence = status
    ? { status }
    : {
        status: "static_from_parser",
        blockedReason: v.reason ?? "not_run",
      };
  return {
    ...meta,
    state: wire ? "complete" : v.path ? "pending" : "unresolved",
    runtime_enforced: Boolean(decoder),
    fixture_tested: cases.every((c) => c.fixture_tested),
    cases,
    evidence,
  };
}
