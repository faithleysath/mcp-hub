import { z } from "zod";
import {
  domain,
  musicEnv,
  metadataWire,
  playlistWire,
  identity,
  o,
  list,
  lit,
  str,
  text,
  n,
  bool,
  dec,
  id,
  ok,
  pageReq,
  songRow,
  playlistRow,
  artistRow,
  albumRow,
  mvRow,
  radioRow,
  userRef,
  profileRoot,
  jsonString,
} from "./primitives";

const l = domain("library");
const owner = musicEnv.extend({
  code: ok,
  playlist: z.union([
    identity.required({ userId: true }),
    identity.extend({ creator: o({ userId: id }) }),
  ]),
});
const intelligent = o({
  code: z.union([z.int(), str.regex(/^-?\d+$/)]),
  reason: z.unknown().optional(),
});
const info = o({ id: id.optional(), songId: id.optional() });
const songs = list(info.extend({ songInfo: info.nullish() }).nullable());
const vipTier = o({ expireTime: n, vipLevel: n.optional() });
const recentItem = z.union([
  o({
    playTime: n,
    resourceId: id.optional(),
    resourceType: str.optional(),
    data: o({ id, name: str }),
  }),
  o({
    playTime: n,
    resourceId: id,
    resourceType: str.optional(),
    resourceName: str.optional(),
  }),
]);
const recentWrap = o({
  code: ok,
  data: o({ list: list(recentItem), total: n }),
});
const recordRow = o({
  playCount: n,
  score: n.optional(),
  song: songRow,
});

export const librarySpecs = [
  l("myProfile", o({ id }), profileRoot, { quirks: ["NQ-06"] }),
  l(
    "level",
    o({}),
    o({
      code: ok,
      data: o({
        level: n,
        nowPlayCount: n,
        nextPlayCount: n,
        nowLoginCount: n,
        nextLoginCount: n,
        progress: z.number(),
        userId: id.optional(),
      }),
    }),
  ),
  l(
    "subcount",
    o({}),
    o({
      code: ok,
      artistCount: n,
      createDjRadioCount: n,
      createdPlaylistCount: n,
      djRadioCount: n,
      mvCount: n,
      programCount: n,
      subPlaylistCount: n,
    }),
  ),
  l(
    "vip",
    o({ userId: id }),
    o({
      code: ok,
      data: o({
        redVipLevel: n,
        associator: vipTier.optional(),
        redplus: vipTier.optional(),
        musicPackage: vipTier.optional(),
      }),
    }),
  ),
  l(
    "followers",
    o({ id, userId: id, time: str, getcounts: lit("true"), ...pageReq }),
    o({
      code: ok,
      followeds: list(userRef.partial().extend({ userId: id })),
      more: bool,
      size: n.optional(),
      newCount: n.optional(),
    }),
    { quirks: ["NQ-09"] },
  ),
  l(
    "mvPlayback",
    o({ id, r: n }),
    o({
      code: ok,
      data: o({
        id,
        url: str.nullable(),
        code: z.int(),
        r: n.optional(),
        expi: n.optional(),
      }),
    }),
    { reason: "requires_target" },
  ),
  l(
    "playback_url",
    o({
      ids: list(dec).min(1).max(5).describe("Track IDs, JSON-encoded in transport"),
      level: z.enum([
        "standard",
        "higher",
        "exhigh",
        "lossless",
        "hires",
        "jyeffect",
        "sky",
        "jymaster",
        "dolby",
        "vivid",
      ]),
      encodeType: z.enum(["flac", "mp3"]),
    }),
    o({
      code: ok,
      data: list(
        o({
          id,
          code: z.int(),
          url: str.nullable(),
          br: n.optional(),
          type: str.nullish(),
          level: str.nullish(),
          time: n.optional(),
          size: n.optional(),
          expi: n.optional(),
        }),
      ),
    }),
    { quirks: ["NQ-01", "NQ-08"] },
  ),
  l(
    "library",
    o({ uid: id, ...pageReq, includeVideo: bool.optional() }),
    o({ code: ok, playlist: list(playlistRow), more: bool }),
    { quirks: ["NQ-06"] },
  ),
  l(
    "checkLiked",
    o({ trackIds: jsonString }),
    o({ code: ok, ids: list(id) }),
  ),
  l(
    "savedArtists",
    o({ uid: id, id, ...pageReq }),
    o({ code: ok, data: list(artistRow), count: n.optional(), hasMore: bool }),
  ),
  l(
    "savedAlbums",
    o({ uid: id, id, ...pageReq }),
    o({
      code: ok,
      data: list(albumRow),
      count: n.optional(),
      paidCount: n.optional(),
      hasMore: bool,
    }),
  ),
  l(
    "savedMvs",
    o({ ...pageReq, total: bool }),
    o({ code: ok, data: list(mvRow), hasMore: bool }),
  ),
  l(
    "savedPodcasts",
    o({ uid: id, id, ...pageReq }),
    o({
      code: ok,
      djRadios: list(radioRow),
      count: n.optional(),
      hasMore: bool,
      time: n.optional(),
    }),
  ),
  l(
    "follows",
    o({ uid: id, id, ...pageReq }),
    o({
      code: ok,
      follow: list(userRef.partial().extend({ userId: id })),
      more: bool,
    }),
  ),
  l(
    "cloud",
    o({ ...pageReq }),
    o({
      code: ok,
      data: list(
        o({
          songId: id,
          songName: str,
          fileName: str.optional(),
          fileSize: n.optional(),
          bitrate: n.optional(),
          addTime: n.optional(),
        }),
      ),
      count: n,
      hasMore: bool,
      size: z.union([n, str.regex(/^\d+$/)]),
      maxSize: z.union([n, str.regex(/^\d+$/)]),
    }),
  ),
  l(
    "dailyTracks",
    o({}),
    o({
      code: ok,
      data: o({
        dailySongs: list(songRow),
        recommendReasons: list(o({ songId: id, reason: str })).optional(),
      }),
    }),
  ),
  l(
    "dailyPlaylists",
    o({}),
    o({ code: ok, recommend: list(playlistRow) }),
  ),
  l(
    "fm",
    o({ mode: lit("DEFAULT"), subMode: str }),
    o({ code: ok, data: list(songRow) }),
  ),
  l(
    "history",
    o({ uid: id, type: z.union([lit(0), lit(1)]) }),
    z.union([
      o({ code: ok, weekData: list(recordRow) }),
      o({ code: ok, allData: list(recordRow) }),
    ]),
  ),
  l("recentTracks", o({ limit: n }), recentWrap),
  l("recentPlaylists", o({ limit: n }), recentWrap),
  l("recentAlbums", o({ limit: n }), recentWrap),
  l("recentPodcasts", o({ limit: n }), recentWrap),
  l(
    "cloudCheck",
    o({
      bitrate: text,
      ext: str,
      length: n,
      md5: text,
      songId: lit("0"),
      version: lit(1),
    }),
    o({ code: ok, songId: id, needUpload: bool }),
    { quirks: ["NQ-02", "NQ-10"] },
  ),
  l("privatePlaylist", o({ id, n: z.int(), s: z.int() }), playlistWire, {
    views: { metadata: metadataWire, owner },
    quirks: ["NQ-06", "NQ-07"],
  }),
  l(
    "intelligence",
    o({
      type: lit("fromPlayOne"),
      playlistId: id,
      songId: id,
      startMusicId: id,
      count: z.int(),
    }),
    intelligent.extend({
      code: z.union([lit(200), str.regex(/^0*200$/)]),
      data: z.union([songs, z.object({ list: songs }), z.object({ songs })]),
    }),
    {
      envelope: intelligent,
      quirks: ["NQ-05", "NQ-07"],
      reason: "recommendation",
    },
  ),
];
