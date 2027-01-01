import { z } from "zod";
import { resourceId } from "../../../shared/contracts";
import { channels } from "../../../servers/netease-music/constants";
import { envelope as baseEnvelope } from "../../../servers/netease-music/protocol/contracts";
import {
  endpoints,
  type Endpoint,
} from "../../../servers/netease-music/protocol/endpoints";
import type { Reason, Variant } from "../registry";

export const o = z.looseObject,
  list = z.array,
  lit = z.literal,
  str = z.string(),
  text = str.min(1),
  n = z.int().nonnegative(),
  bool = z.boolean(),
  dec = str.regex(/^\d{1,24}$/),
  id = resourceId,
  ok = lit(200),
  emptyObj = o({}),
  jsonString = text,
  numOrDec = z.union([z.int(), dec]),
  nullableId = id.nullish(),
  nullableStr = str.nullish(),
  nullableBool = bool.nullish();

export const pageReq = { limit: n, offset: n };
export const artistRef = o({ id: id.optional(), name: str });
export const albumRef = o({ id: id.optional(), name: str });
export const privRef = o({ id: id.optional(), fee: z.int().optional() });
export const songRow = o({
  id,
  name: str,
  ar: list(artistRef).optional(),
  artists: list(artistRef).optional(),
  al: albumRef.optional(),
  album: albumRef.optional(),
  dt: n.optional(),
  duration: n.optional(),
  fee: z.int().optional(),
  mv: id.optional(),
  mvid: id.optional(),
  publishTime: z.union([z.int(), str]).optional(),
  privilege: privRef.optional(),
});
export const userRef = o({
  userId: id,
  nickname: str,
  signature: nullableStr,
  follows: n.optional(),
  followeds: n.optional(),
});
export const playlistRow = o({
  id,
  name: str,
  userId: nullableId,
  creator: userRef.partial().nullish(),
  trackCount: n,
  playCount: n.optional(),
  privacy: z.union([lit(0), lit(10)]).optional(),
  specialType: z.int().optional(),
  subscribed: nullableBool,
  subscribedCount: n.optional(),
  description: nullableStr,
  tags: list(str).optional(),
  updateTime: n.optional(),
  createTime: n.optional(),
});
export const artistRow = o({
  id,
  name: str,
  albumSize: n.optional(),
  mvSize: n.optional(),
  musicSize: n.optional(),
});
export const albumRow = o({
  id,
  name: str,
  artist: artistRef.optional(),
  artists: list(artistRef).optional(),
  size: n.optional(),
  publishTime: n.optional(),
  type: nullableStr,
  company: nullableStr,
  description: nullableStr,
});
export const mvRow = o({
  id,
  name: str,
  artistId: nullableId,
  artists: list(artistRef).optional(),
  duration: n.optional(),
  playCount: n.optional(),
  publishTime: z.union([z.int(), str]).optional(),
});
export const radioRow = o({
  id,
  name: str,
  programCount: n.optional(),
  playCount: n.optional(),
  subCount: n.optional(),
  createTime: n.optional(),
  category: nullableStr,
  categoryId: nullableId,
  finished: nullableBool,
  subed: nullableBool,
  lastProgramName: nullableStr,
  lastProgramCreateTime: n.optional(),
  newProgramCount: n.optional(),
});
export const programRow = o({
  id,
  name: str,
  duration: n.optional(),
  createTime: n.optional(),
  serialNum: n.optional(),
  subscribed: nullableBool,
  radio: radioRow.partial().optional(),
  mainSong: songRow.partial().optional(),
});
export const commentRow = o({
  commentId: id,
  content: str,
  time: n,
  likedCount: n.optional(),
  replyCount: n.optional(),
  user: userRef.partial().optional(),
  beReplied: list(o({ content: nullableStr })).nullish(),
  showFloorComment: o({ replyCount: n.optional() }).nullish(),
});
export const profileRoot = o({
  code: ok,
  level: n.optional(),
  listenSongs: n.optional(),
  createDays: n.optional(),
  peopleCanSeeMyPlayRecord: bool.optional(),
  profile: userRef.extend({
    playlistCount: n.optional(),
    playlistBeSubscribedCount: n.optional(),
    eventCount: n.optional(),
    vipType: z.int().optional(),
  }),
});

export const ackWire = o({ code: ok });
export const musicEnv = baseEnvelope;
export const qrEnv = o({
  code: z.int(),
  reason: z.union([str, z.number()]).nullish(),
});

export type NeteaseGroup =
  | "auth"
  | "discovery"
  | "catalog"
  | "library"
  | "messages"
  | "mutations";

export type NeteaseSpec = Extract<Variant, { service: "netease" }> &
  Required<
    Pick<
      Variant,
      | "request"
      | "envelope"
      | "wire"
      | "path"
      | "host"
      | "method"
      | "quirkRefs"
      | "group"
    >
  >;

function defaultReason(id: Endpoint): Reason | undefined {
  const e = endpoints[id];
  if (
    [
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
  )
    return "recommendation";
  if (
    ["fingerprint", "unifymatch", "cloudCheck", "msgPrivateHistory"].includes(
      id,
    )
  )
    return "upstream_restricted";
  if (id === "refresh") return "anti_logout";
  if (e.auth) return "auth_primitive";
  if (id === "playback_url" || id === "vip") return "non_vip_only";
  if (e.write)
    return /like|follow|subscribe/i.test(id)
      ? "anti_stranger_spam"
      : "unsafe_write";
  return undefined;
}

type SpecOpts = {
  quirks?: readonly string[];
  envelope?: z.ZodType;
  scenario?: Variant["scenario"];
  reason?: Reason;
  single?: boolean;
};

export function domain(group: NeteaseGroup) {
  return (
    id: Endpoint,
    request: z.ZodType,
    wire: z.ZodType,
    opts: SpecOpts = {},
  ): NeteaseSpec => {
    const e = endpoints[id];
    const reason = opts.reason ?? defaultReason(id);
    const effect = e.auth ? "auth" : e.write ? "write" : "read";
    return {
      service: "netease",
      id,
      group,
      variant: id === "create" ? "synthetic_private" : e.channel,
      lane: e.lane,
      effect,
      channel: e.channel,
      host:
        id === "unifymatch"
          ? "https://interface3.music.163.com"
          : channels[e.android || id === "fingerprint" ? "android" : e.channel],
      method: "POST",
      path: `/${id === "fingerprint" ? "api" : e.channel}/${e.path}`,
      slots: e.path.includes(":id") ? ["id"] : [],
      request,
      envelope: opts.envelope ?? musicEnv,
      wire,
      quirkRefs: opts.quirks
        ? [...opts.quirks]
        : [e.write ? "NQ-10" : "NQ-01"],
      ...(reason ? { reason } : {}),
      ...(opts.scenario ? { scenario: opts.scenario } : {}),
    };
  };
}

export function tier(
  group: NeteaseGroup,
  id: "playlist" | "privatePlaylist" | "tracks" | "intelligence",
  request: z.ZodType,
  quirks: readonly string[],
  reason?: Reason,
): NeteaseSpec {
  const e = endpoints[id];
  return {
    service: "netease",
    id,
    group,
    variant: e.channel,
    lane: e.lane,
    effect: "read",
    channel: e.channel,
    host: channels[e.channel],
    method: "POST",
    path: `/${e.channel}/${e.path}`,
    slots: [],
    request,
    envelope: e.contract.envelope,
    wire: e.contract.wire,
    decoder: e.contract.decode,
    quirkRefs: [...quirks],
    ...(reason ? { reason } : {}),
  };
}
