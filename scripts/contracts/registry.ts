import { existsSync, readFileSync } from "node:fs";
import { z } from "zod";
import { resourceId } from "../../shared/contracts";
import type { TomatoId } from "../../servers/tomato-novel/protocol/catalog-ids";
import { tomatoVariants } from "./tomato";
import {
  endpoints,
  type Endpoint,
} from "../../servers/netease-music/protocol/endpoints";
import { channels } from "../../servers/netease-music/constants";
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
const playlist = z.looseObject({ id: resourceId, n: z.int(), s: z.int() });
const inputs = {
  playlist,
  privatePlaylist: playlist,
  tracks: z.looseObject({
    c: z.string().describe("JSON-encoded song ID records"),
  }),
  intelligence: z.looseObject({
    type: z.literal("fromPlayOne"),
    playlistId: resourceId,
    songId: resourceId,
    startMusicId: resourceId,
    count: z.int(),
  }),
  create: z.looseObject({
    name: z.string(),
    privacy: z.literal(10),
    type: z.literal("NORMAL"),
  }),
  library: z.looseObject({ uid: resourceId, limit: z.int(), offset: z.int() }),
} satisfies Partial<Record<Endpoint, z.ZodType>>;
function music(id: Endpoint): Variant[] {
  const e = endpoints[id];
  const channel = e.channel;
  const effect = e.auth ? "auth" : e.write ? "write" : "read";
  const reason: Reason | undefined = [
    "dailyTracks",
    "dailyPlaylists",
    "fm",
    "intelligence",
    "pickedSongs",
    "pickedMvs",
    "pickedPrograms",
    "pickedPlaylists",
    "recommendedPodcasts",
  ].includes(id)
    ? "recommendation"
    : ["fingerprint", "unifymatch", "cloudCheck", "msgPrivateHistory"].includes(
          id,
        )
      ? "upstream_restricted"
      : id === "refresh"
        ? "anti_logout"
        : e.auth
          ? "auth_primitive"
          : id === "playback_url" || id === "vip"
            ? "non_vip_only"
            : e.write
              ? /like|follow|subscribe/i.test(id)
                ? "anti_stranger_spam"
                : "unsafe_write"
              : undefined;
  return [
    {
      service: "netease",
      id,
      variant: id === "create" ? "synthetic_private" : channel,
      lane: e.lane,
      effect,
      channel,
      host:
        id === "unifymatch"
          ? "https://interface3.music.163.com"
          : channels[e.android || id === "fingerprint" ? "android" : channel],
      method: "POST",
      path: `/${id === "fingerprint" ? "api" : channel}/${e.path}`,
      slots: e.path.includes(":id") ? ["id"] : [],
      ...(reason ? { reason } : {}),
      ...("contract" in e
        ? {
            wire: e.contract.wire,
            envelope: e.contract.envelope,
            decoder: e.contract.decode,
          }
        : {}),
      ...(Object.hasOwn(inputs, id)
        ? { request: inputs[id as keyof typeof inputs] }
        : {}),
    },
  ];
}
export const variants = [
  ...tomatoVariants,
  ...(Object.keys(endpoints) as Endpoint[]).flatMap(music),
];
const counts = new Map<string, number>();
for (const { id } of variants) counts.set(id, (counts.get(id) ?? 0) + 1);
export function contractKey(v: Variant) {
  return (counts.get(v.id) ?? 0) > 1
    ? [v.id, v.variant, v.lane].join("_")
    : v.id;
}
export function grouped(v: Variant) {
  return v.service === "tomato" && !!v.group && !v.decoder;
}
export function fixture(v: Variant) {
  if (grouped(v))
    return (
      "tests/fixtures/tomato/specs/" +
      (v.group === "shelf" && v.variant === "web" ? "shelf-web" : v.group) +
      ".json"
    );
  return `tests/fixtures/${v.service === "tomato" ? "tomato/contracts" : "netease"}/${contractKey(v)}.json`;
}
// Offline evidence is endpoint status only. Empty playlist reads do not prove track shape.
const musicEvidence: Partial<
  Record<Endpoint, Exclude<Evidence["status"], "static_from_parser">>
> = {
  myProfile: "live_captured",
  library: "live_captured",
  privatePlaylist: "live_empty_only",
  level: "live_captured",
  subcount: "live_captured",
  vip: "live_non_vip_tier",
  savedArtists: "live_empty_only",
  savedAlbums: "live_empty_only",
  savedMvs: "live_empty_only",
  savedPodcasts: "live_empty_only",
  cloud: "live_empty_only",
  unread: "live_captured",
  checkLiked: "live_empty_only",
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
function caseNames(v: Variant) {
  const negative = ["rejected", "invalid"];
  if (v.id === "API-147")
    return ["success", "confirmed", "new", "scanned", "expired", ...negative];
  if (v.scenario) return [v.scenario, ...negative];
  if (v.service === "tomato" && singleResult.has(v.id))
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
      : v.id === "API-086"
        ? "live_captured"
        : undefined;
  const evidence: Evidence = status
    ? { status }
    : {
        status: "static_from_parser",
        blockedReason:
          v.id === "API-123"
            ? "wire_drift"
            : v.id === "removePlaylist"
              ? "circuit_broken"
              : v.id === "editTracks"
                ? "upstream_restricted"
                : (v.reason ?? "not_run"),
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
