import { z } from "zod";
import {
  domain,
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
  playlistRow,
  artistRow,
  albumRow,
  mvRow,
  radioRow,
  programRow,
  userRef,
  jsonString,
} from "./primitives";

const d = domain("discovery");
const stylePage = o({
  tagId: id,
  size: n,
  cursor: n,
  sort: z.int().min(0).max(2),
});
const styleMeta = o({ total: n.optional(), more: bool.optional() }).optional();

export const discoverySpecs = [
  d(
    "search",
    o({
      s: text,
      type: z.union([
        lit(1),
        lit(10),
        lit(100),
        lit(1000),
        lit(1002),
        lit(1004),
        lit(1006),
        lit(1009),
      ]),
      ...pageReq,
      total: bool,
    }),
    o({
      code: ok,
      result: z.union([
        o({ songs: list(songRow), songCount: n.optional() }),
        o({ playlists: list(playlistRow), playlistCount: n.optional() }),
        o({ artists: list(artistRow), artistCount: n.optional() }),
        o({ albums: list(albumRow), albumCount: n.optional() }),
        o({ djRadios: list(radioRow), djRadiosCount: n.optional() }),
        o({ mvs: list(mvRow), mvCount: n.optional() }),
        o({
          userprofiles: list(userRef.partial().extend({ userId: id })),
          userprofileCount: n.optional(),
        }),
      ]),
    }),
    { quirks: ["NQ-01", "NQ-09"] },
  ),
  d(
    "suggest",
    o({ s: text, type: lit("1").optional() }),
    o({
      code: ok,
      result: o({
        allMatch: list(o({ keyword: str })),
      }),
    }),
  ),
  d(
    "hot",
    o({ type: lit(1111) }),
    o({
      code: ok,
      result: o({ hots: list(o({ first: str })) }),
    }),
  ),
  d(
    "hotDetail",
    o({ id: lit(1) }),
    o({
      code: ok,
      data: o({
        itemList: list(
          o({
            searchWord: str,
            content: str.optional(),
            score: n.optional(),
            iconType: z.int().optional(),
          }),
        ),
      }),
    }),
  ),
  d(
    "suggestions",
    o({ s: text }),
    o({
      code: ok,
      result: z.union([
        o({ songs: list(songRow) }),
        o({ artists: list(artistRow) }),
        o({ albums: list(albumRow) }),
        o({ playlists: list(playlistRow) }),
      ]),
    }),
  ),
  d(
    "styleHead",
    o({ tagId: id }),
    o({
      code: ok,
      data: o({
        tagId: id,
        name: str,
        level: n.optional(),
        songNum: n.optional(),
        desc: str.optional(),
      }),
    }),
  ),
  d(
    "styleAlbums",
    stylePage,
    o({ code: ok, data: o({ albums: list(albumRow), page: styleMeta }) }),
  ),
  d(
    "styleArtists",
    stylePage,
    o({ code: ok, data: o({ artists: list(artistRow), page: styleMeta }) }),
  ),
  d(
    "stylePlaylists",
    stylePage,
    o({
      code: ok,
      data: o({
        playlist: list(
          o({
            id,
            name: str,
            playCount: n.optional(),
            songCount: n.optional(),
            userId: id.optional(),
            userName: str.optional(),
          }),
        ),
        page: styleMeta,
      }),
    }),
  ),
  d(
    "styleSongs",
    stylePage,
    o({ code: ok, data: o({ songs: list(songRow), page: styleMeta }) }),
  ),
  d(
    "styles",
    o({}),
    o({
      code: ok,
      data: list(
        o({
          tagId: id,
          level: n.optional(),
          childrenTags: list(
            o({ tagId: id, level: n.optional(), childrenTags: z.null().optional() }),
          ).nullish(),
        }),
      ),
    }),
  ),
  d(
    "topArtists",
    o({ ...pageReq, total: bool.optional() }),
    o({ code: ok, artists: list(artistRow), more: bool }),
  ),
  d(
    "artists",
    o({ ...pageReq, type: z.int(), area: z.int(), initial: z.int() }),
    o({ code: ok, artists: list(artistRow), more: bool }),
  ),
  d(
    "topMvs",
    o({ ...pageReq, area: str.optional(), total: bool.optional() }),
    o({ code: ok, data: list(mvRow), hasMore: bool.optional(), updateTime: n.optional() }),
  ),
  d(
    "firstMvs",
    o({ area: str.optional(), limit: n }),
    o({ code: ok, data: list(mvRow) }),
    { quirks: ["NQ-09"] },
  ),
  d(
    "mvs",
    o({ ...pageReq, total: lit("true"), tags: jsonString }),
    o({ code: ok, data: list(mvRow), count: n.optional(), hasMore: bool }),
    { quirks: ["NQ-08"] },
  ),
  d(
    "similarMvs",
    o({ mvid: id, limit: n }),
    o({ code: ok, mvs: list(mvRow) }),
    { quirks: ["NQ-09"] },
  ),
  d(
    "similarArtists",
    o({ artistid: id, limit: n }),
    o({ code: ok, artists: list(artistRow) }),
    { quirks: ["NQ-09"] },
  ),
  d(
    "similarPlaylists",
    o({ songid: id, limit: n }),
    o({ code: ok, playlists: list(playlistRow) }),
    { quirks: ["NQ-09"] },
  ),
  d(
    "podcastCategories",
    o({}),
    o({ code: ok, categories: list(o({ id, name: str })) }),
    { quirks: ["NQ-09"] },
  ),
  d(
    "podcasts",
    o({ ...pageReq }),
    o({ code: ok, djRadios: list(radioRow), hasMore: bool }),
  ),
  d(
    "categoryPodcasts",
    o({ cateId: id, ...pageReq }),
    o({ code: ok, djRadios: list(radioRow), count: n.optional(), hasMore: bool }),
  ),
  d(
    "topPodcasts",
    o({ offset: n.optional(), limit: n, type: z.union([lit(0), lit(1)]) }),
    o({ code: ok, toplist: list(radioRow), updateTime: n.optional() }),
    { quirks: ["NQ-09"] },
  ),
  d(
    "recommendedPodcasts",
    o({ limit: n }),
    o({ code: ok, djRadios: list(radioRow) }),
    { quirks: ["NQ-09"] },
  ),
  d(
    "topPrograms",
    o({ offset: n.optional(), limit: n }),
    o({
      code: ok,
      toplist: list(o({ program: programRow, rank: n.optional(), score: n.optional() })),
      updateTime: n.optional(),
    }),
    { quirks: ["NQ-09"] },
  ),
  d(
    "pickedPlaylists",
    o({ limit: n }),
    o({ code: ok, result: list(playlistRow.partial().extend({ id, name: str })) }),
    { quirks: ["NQ-09"] },
  ),
  d(
    "pickedSongs",
    o({ limit: n }),
    o({
      code: ok,
      result: list(o({ song: songRow, copywriter: str.nullish() })),
    }),
    { quirks: ["NQ-09"] },
  ),
  d(
    "pickedMvs",
    o({ limit: n }),
    o({ code: ok, result: list(mvRow) }),
    { quirks: ["NQ-09"] },
  ),
  d(
    "pickedPrograms",
    o({ limit: n }),
    o({
      code: ok,
      result: list(o({ program: programRow, copywriter: str.nullish() })),
    }),
    { quirks: ["NQ-09"] },
  ),
  d(
    "exclusive",
    o({ limit: n }),
    o({ code: ok, result: list(o({ id, name: str })) }),
    { quirks: ["NQ-09"] },
  ),
  d(
    "charts",
    o({}),
    o({
      code: ok,
      list: list(playlistRow.extend({ updateFrequency: str.nullish() })),
    }),
  ),
  d(
    "playlists",
    o({ ...pageReq, cat: text.optional(), order: z.enum(["hot", "new"]), total: bool.optional() }),
    o({ code: ok, cat: str.optional(), playlists: list(playlistRow), more: bool, total: n }),
  ),
  d(
    "highQuality",
    o({ cat: text, limit: n, lasttime: n }),
    o({ code: ok, playlists: list(playlistRow), lasttime: n, more: bool, total: n }),
    { quirks: ["NQ-09"] },
  ),
  d(
    "newSongs",
    o({ areaId: n }),
    o({ code: ok, data: list(songRow) }),
  ),
  d(
    "newAlbums",
    o({ ...pageReq, area: text, total: bool.optional() }),
    o({ code: ok, albums: list(albumRow), total: n }),
  ),
];
