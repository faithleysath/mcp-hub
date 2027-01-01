import { existsSync, readFileSync } from "node:fs";
import { z } from "zod";
import { resourceId } from "../../shared/contracts";
import {
  ALL_UPSTREAM_IDS,
  type TomatoId,
} from "../../servers/tomato-novel/protocol/catalog-ids";
import {
  contracts,
  consume,
  decodeDetails,
  decodeFallback,
  decodeShelf,
  decodeSummaries,
  H_SINF_B,
} from "../../servers/tomato-novel/protocol/contracts";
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
};
const decoders = {
  "API-089": consume,
  "API-092": decodeSummaries,
  "API-123": decodeShelf,
  "API-130": decodeDetails,
  "API-157": decodeFallback,
} satisfies Record<keyof typeof contracts, unknown>;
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
const web = "https://fanqienovel.com";
function tomato(id: TomatoId): Variant[] {
  const base = { service: "tomato", id, effect: "read" } as const;
  if (Object.hasOwn(contracts, id)) {
    const key = id as keyof typeof contracts;
    const c = contracts[key];
    return [
      {
        ...base,
        ...c.route,
        variant: c.variant,
        wire: c.wire,
        decoder: decoders[key],
      },
    ];
  }
  const route = (
    variant: string,
    lane: string,
    path: string,
    host: string = H_SINF_B,
    method = "GET",
  ): Variant => ({ ...base, variant, lane, path, host, method });
  switch (id) {
    case "API-081":
    case "API-082":
      return [
        route(
          "app",
          id === "API-081" ? "public" : "user",
          "/reading/bookapi/bookmall/tab/v",
        ),
      ];
    case "API-133":
      return [
        route("app", "user", "/reading/bookapi/read_history/list/v1/"),
        route(
          "web",
          "user",
          "/reading/bookapi/read_history/list/v:version/",
          web,
        ),
      ];
    case "API-112":
    case "API-117": {
      const path = `/reading/ugc/${id === "API-112" ? "item/bullet" : "book/circle"}/comment/v:version/`;
      return [
        route("signed", "public", path),
        route("unsigned", "public", path, "https://reading.snssdk.com"),
      ];
    }
    case "API-174":
      return ["public", "user"].map((lane) => ({
        ...route(
          lane,
          lane,
          "/novel/commentapi/user/profile/:userId/v1",
          H_SINF_B,
          "POST",
        ),
        slots: ["userId"],
      }));
    case "API-119":
    case "API-120":
    case "API-122":
    case "API-172":
    case "API-173":
      return [
        {
          ...base,
          variant: "app",
          lane: "user",
          effect: "write",
          reason: "anti_stranger_spam",
        },
      ];
    case "API-134":
    case "API-135":
    case "API-136":
    case "API-142":
    case "API-168":
    case "API-169":
    case "API-171":
      return [
        {
          ...base,
          variant: ["API-134", "API-135", "API-136"].includes(id)
            ? "web"
            : "app",
          lane: "user",
          effect: "write",
          reason: "unsafe_write",
        },
      ];
    case "API-146":
    case "API-147":
    case "API-148":
    case "API-149":
    case "API-150":
    case "API-151":
    case "API-152":
    case "API-153":
      return [
        {
          ...base,
          variant: "unresolved",
          lane: "unresolved",
          effect: "auth",
          reason: "auth_primitive",
        },
      ];
    case "API-126":
    case "API-127":
    case "API-128":
    case "API-129":
    case "API-137":
    case "API-140":
    case "API-144":
    case "API-145":
    case "API-164":
    case "API-165":
    case "API-166":
    case "API-167":
    case "API-170":
    case "API-175":
    case "API-180":
    case "API-181":
    case "API-182":
      return [
        {
          ...base,
          variant: id === "API-140" || id === "API-144" ? "web" : "app",
          lane: "user",
        },
      ];
    case "API-104":
    case "API-154":
    case "API-155":
    case "API-156":
      return [
        {
          ...base,
          variant: "unresolved",
          lane: "public",
          reason: "upstream_restricted",
        },
      ];
    case "API-070":
    case "API-071":
    case "API-072":
    case "API-073":
    case "API-077":
    case "API-079":
    case "API-085":
    case "API-086":
    case "API-087":
    case "API-088":
    case "API-090":
    case "API-094":
    case "API-096":
    case "API-097":
    case "API-098":
    case "API-099":
    case "API-100":
    case "API-101":
    case "API-102":
    case "API-103":
    case "API-105":
    case "API-106":
    case "API-109":
    case "API-110":
    case "API-111":
    case "API-113":
    case "API-114":
    case "API-115":
    case "API-116":
    case "API-118":

    case "API-159":
    case "API-160":
    case "API-163":
    case "API-176":
    case "API-177":
    case "API-178":
    case "API-179":
      return [{ ...base, variant: "unresolved", lane: "public" }];
    case "API-089":
    case "API-092":
    case "API-123":
    case "API-130":
    case "API-157":
      throw Error("Missing runtime contract");
    default:
      return id satisfies never;
  }
}
export const variants = [
  ...ALL_UPSTREAM_IDS.flatMap(tomato),
  ...(Object.keys(endpoints) as Endpoint[]).flatMap(music),
];
const counts = new Map<string, number>();
for (const { id } of variants) counts.set(id, (counts.get(id) ?? 0) + 1);
export function contractKey(v: Variant) {
  return (counts.get(v.id) ?? 0) > 1
    ? [v.id, v.variant, v.lane].join("_")
    : v.id;
}
export function fixture(v: Variant) {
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
export function describe(v: Variant) {
  const { wire, envelope, decoder, request, ...meta } = v;
  const path = fixture(v);
  const samples: unknown =
    v.wire && existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : [];
  const cases = ["full", "empty", "rejected", "invalid"].map((name, index) => ({
    name,
    state: wire ? "shaped" : "pending",
    fixture_tested: Array.isArray(samples) && Object.hasOwn(samples, index),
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
