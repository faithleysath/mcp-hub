import { z } from "zod";
import {
  domain,
  musicEnv,
  metadataWire,
  playlistWire,
  o,
  list,
  lit,
  str,
  text,
  n,
  bool,
  id,
  ok,
  pageReq,
  songRow,
  artistRow,
  albumRow,
  mvRow,
  radioRow,
  programRow,
  commentRow,
  playlistRow,
  profileRoot,
  jsonString,
} from "./primitives";

const c = domain("catalog");
const lyricBlock = o({ lyric: str, version: n.optional() }).optional();
const matchResult = o({
  song: o({
    id,
    name: str,
    artists: list(o({ id: id.optional(), name: str })),
    album: o({ id: id.optional(), name: str }).optional(),
    duration: n.optional(),
  }),
  startTime: n.optional(),
});
const specBlock = o({
  br: n.optional(),
  fid: z.union([n, id]).nullish(),
  size: n.optional(),
  sr: n.optional(),
  vd: z.number().nullish(),
});

export const catalogSpecs = [
  c(
    "fingerprint",
    o({
      duration: z.number().positive(),
      sessionId: text,
      algorithmCode: lit("shazam_v2"),
      times: lit(1),
      decrypt: lit(1),
      rawdata: text,
    }),
    o({
      code: ok,
      data: o({
        result: list(matchResult).nullable(),
        noMatchReason: z.int().optional(),
      }),
    }),
    { quirks: ["NQ-02"] },
  ),
  c(
    "unifymatch",
    o({
      duration: z.number().positive(),
      sessionId: text,
      queryId: text,
      recordAudio: text,
      recordAudioFormat: z.enum(["WAV", "AAC"]),
      recordType: lit(10),
      algorithmCode: lit("ASR"),
      algorithmVer: lit("1.0.0"),
      identifyTab: lit("0"),
      sceneParams: jsonString,
    }),
    o({
      code: ok,
      data: o({
        result: list(matchResult),
        noMatchReason: z.int().optional(),
      }),
    }),
    { quirks: ["NQ-02"] },
  ),
  c("publicUser", o({ id }), profileRoot, { quirks: ["NQ-06"] }),
  c(
    "publicPlaylists",
    o({ uid: id, ...pageReq }),
    o({ code: ok, playlist: list(playlistRow), more: bool }),
    { quirks: ["NQ-06"] },
  ),
  c(
    "artistBio",
    o({ id }),
    o({
      code: ok,
      briefDesc: str.optional(),
      introduction: list(o({ ti: str, txt: str })),
      count: n.optional(),
    }),
  ),
  c(
    "artistMvs",
    o({ artistId: id, ...pageReq, total: bool.optional() }),
    o({ code: ok, mvs: list(mvRow), hasMore: bool, time: n.optional() }),
  ),
  c(
    "voiceLyric",
    o({ programId: id }),
    o({ code: ok, data: o({ lyricUrl: str.nullish() }) }),
  ),
  c(
    "userEvents",
    o({ id, time: z.int(), limit: n, getcounts: bool }),
    o({
      code: ok,
      events: list(o({ id, type: z.int().optional(), json: str.optional() })),
      lasttime: z.int().optional(),
      more: bool,
    }),
  ),
  c(
    "playlistDynamic",
    o({ id }),
    o({
      code: ok,
      commentCount: n,
      playCount: n,
      shareCount: n,
      bookedCount: n.optional(),
      subscribed: bool.optional(),
    }),
  ),
  c(
    "qualitySpecs",
    o({ songId: id }),
    o({
      code: ok,
      data: o({
        songId: id,
        l: specBlock.nullish(),
        m: specBlock.nullish(),
        h: specBlock.nullish(),
        sq: specBlock.nullish(),
        hr: specBlock.nullish(),
      }),
    }),
  ),
  c(
    "lyrics",
    o({
      id,
      cp: bool.optional(),
      lv: z.int(),
      kv: z.int(),
      tv: z.int(),
      rv: z.int().optional(),
      yv: z.int().optional(),
    }),
    z.union([
      o({
        code: ok,
        lrc: o({ lyric: text, version: n.optional() }),
        tlyric: lyricBlock,
        klyric: lyricBlock,
        romalrc: lyricBlock,
        yrc: lyricBlock,
        pureMusic: bool.optional(),
        uncollected: bool.optional(),
      }),
      o({ code: ok, pureMusic: lit(true), lrc: lyricBlock }),
      o({ code: ok, uncollected: lit(true), lrc: lyricBlock }),
    ]),
  ),
  c(
    "relations",
    o({ extJson: jsonString, positionCode: lit("songWikiMainPosition") }),
    o({
      code: ok,
      data: o({
        blocks: list(
          o({
            rnData: z.union([
              o({ simSongs: list(songRow) }),
              o({ artists: list(o({ artistId: id, artistName: str })) }),
              o({ simPlaylist: list(o({ playlistId: id, name: str })) }),
              o({ moreVersionSongs: list(songRow) }),
            ]),
          }),
        ),
      }),
    }),
  ),
  c(
    "wiki",
    o({ songId: id }),
    o({
      code: ok,
      data: o({
        blocks: list(
          o({
            code: str.optional(),
            creatives: list(
              o({
                resources: list(
                  o({
                    resourceId: id,
                    resourceType: z.enum(["SONG", "PLAYLIST"]),
                    uiElement: o({ mainTitle: o({ title: str }) }).optional(),
                  }),
                ),
              }),
            ),
          }),
        ),
      }),
    }),
  ),
  c(
    "similar",
    o({ songid: id, limit: n, offset: n }),
    o({ code: ok, songs: list(songRow) }),
  ),
  c(
    "artist",
    o({ id }),
    o({ code: ok, artist: artistRow, hotSongs: list(songRow).optional(), more: bool.optional() }),
  ),
  c(
    "artistSongs",
    o({ id, ...pageReq, order: z.enum(["hot", "time"]) }),
    o({ code: ok, songs: list(songRow), more: bool, total: n.optional() }),
  ),
  c(
    "artistAlbums",
    o({ id, ...pageReq, total: bool }),
    o({ code: ok, artist: artistRow.optional(), hotAlbums: list(albumRow), more: bool }),
  ),
  c(
    "album",
    o({ id, offset: n.optional(), limit: n.optional() }),
    o({ code: ok, album: albumRow, songs: list(songRow) }),
  ),
  c(
    "podcast",
    o({ id }),
    z.union([
      o({ code: ok, data: radioRow }),
      o({ code: ok, djRadio: radioRow }),
    ]),
  ),
  c(
    "programs",
    o({ id, radioId: id, ...pageReq, asc: bool.optional() }),
    o({ code: ok, programs: list(programRow), count: n.optional(), more: bool }),
  ),
  c(
    "episode",
    o({ id }),
    o({ code: ok, program: programRow }),
  ),
  c(
    "mv",
    o({ id, mvid: id }),
    o({ code: ok, data: mvRow }),
  ),
  c(
    "comments",
    o({
      threadId: text,
      cursor: str,
      pageNo: n,
      pageSize: n,
      sortType: z.int().min(1).max(3),
      showInner: bool,
    }),
    o({
      code: ok,
      data: o({
        comments: list(commentRow),
        cursor: str.optional(),
        hasMore: bool,
        totalCount: n.optional(),
      }),
    }),
  ),
  c(
    "replies",
    o({ threadId: text, parentCommentId: id, time: str, limit: n }),
    o({
      code: ok,
      data: o({
        comments: list(commentRow),
        hasMore: bool,
        time: z.int().optional(),
        totalCount: n.optional(),
      }),
    }),
  ),
  c(
    "tracks",
    o({ c: jsonString.describe("JSON-encoded song ID records") }),
    musicEnv.extend({
      code: ok,
      songs: list(o({ id })),
      privileges: list(o({ id })).nullish(),
    }),
    { quirks: ["NQ-01", "NQ-07"] },
  ),
  c("playlist", o({ id, n: z.int(), s: z.int() }), playlistWire, {
    views: { metadata: metadataWire },
    quirks: ["NQ-06", "NQ-07"],
  }),
];
