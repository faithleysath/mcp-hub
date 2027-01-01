import {
  playlistContract,
  privatePlaylistContract,
  tracksContract,
  intelligenceContract,
} from "./contracts";
type Channel = "weapi" | "eapi";
function read<L extends "user" | "anon">(
  lane: L,
  path: string,
  channel: Channel = "weapi",
) {
  return {
    lane,
    path,
    channel,
    write: false,
    android: false,
    auth: false,
  } as const;
}
function write(path: string, channel: Channel = "weapi", android = false) {
  return {
    lane: "user",
    path,
    channel,
    write: true,
    android,
    auth: false,
  } as const;
}
function auth<L extends "user" | "anon">(lane: L, path: string) {
  return {
    lane,
    path,
    channel: "eapi",
    write: false,
    android: false,
    auth: true,
  } as const;
}
const guest = (path: string, channel?: Channel) => read("anon", path, channel);
const personal = (path: string, channel?: Channel) =>
  read("user", path, channel);
type Covered = "playlist" | "privatePlaylist" | "tracks" | "intelligence";
export type CoveredRead<K extends Covered> = {
  lane: K extends "playlist" | "tracks" ? "anon" : "user";
  write: false;
  auth: false;
  effect: "read";
  channel: "eapi";
  android: false;
  path: string;
  contract: K extends "tracks"
    ? typeof tracksContract
    : K extends "intelligence"
      ? typeof intelligenceContract
      : K extends "privatePlaylist"
        ? typeof privatePlaylistContract
        : typeof playlistContract;
};
function covered<L extends "anon" | "user", T>(
  lane: L,
  path: string,
  contract: T,
) {
  return {
    ...read(lane, path, "eapi"),
    channel: "eapi",
    effect: "read",
    contract,
  } as const;
}
export const endpoints = {
  register: auth("anon", "register/anonimous"),
  qrStart: auth("anon", "login/qrcode/unikey"),
  qrPoll: auth("anon", "login/qrcode/client/login"),
  verify: auth("user", "w/nuser/account/get"),
  refresh: auth("user", "login/token/refresh"),
  fingerprint: guest("music/audio/match"),
  unifymatch: guest("music/hum/audio/unifymatch", "eapi"),
  search: guest("cloudsearch/pc"),
  suggest: guest("search/suggest/keyword"),
  hot: guest("search/hot"),
  hotDetail: guest("search/pc/chart/detail"),
  suggestions: guest("search/suggest/web"),
  publicUser: guest("v1/user/detail/:id"),
  publicPlaylists: guest("user/playlist"),
  myProfile: personal("v1/user/detail/:id"),
  level: personal("user/level"),
  subcount: personal("subcount"),
  vip: personal("music-vip-membership/front/vip/info"),
  followers: personal("user/getfolloweds/:id"),
  mvPlayback: personal("song/enhance/play/mv/url"),
  styleHead: guest("style-tag/home/head"),
  styleAlbums: guest("style-tag/home/album"),
  styleArtists: guest("style-tag/home/artist"),
  stylePlaylists: guest("style-tag/home/playlist"),
  topArtists: guest("artist/top"),
  artistBio: guest("artist/introduction"),
  artistMvs: guest("artist/mvs"),
  topMvs: guest("mv/toplist"),
  firstMvs: guest("mv/first"),
  similarMvs: guest("discovery/simiMV"),
  similarArtists: guest("discovery/simiArtist"),
  similarPlaylists: guest("discovery/simiPlaylist"),
  podcastCategories: guest("djradio/category/get"),
  topPodcasts: guest("djradio/toplist"),
  recommendedPodcasts: guest("djradio/recommend/v1"),
  topPrograms: guest("program/toplist"),
  voiceLyric: guest("voice/lyric/get"),
  userEvents: guest("event/get/:id"),
  pickedPlaylists: guest("personalized/playlist"),
  pickedSongs: guest("personalized/newsong"),
  pickedMvs: guest("personalized/mv"),
  pickedPrograms: guest("personalized/djprogram"),
  exclusive: guest("personalized/privatecontent"),
  playlistDynamic: guest("playlist/detail/dynamic"),
  charts: guest("toplist/detail"),
  playlists: guest("playlist/list"),
  highQuality: guest("playlist/highquality/list"),
  newSongs: guest("v1/discovery/new/songs"),
  newAlbums: guest("album/new"),
  artists: guest("v1/artist/list"),
  styles: guest("tag/list/get"),
  styleSongs: guest("style-tag/home/song"),
  mvs: guest("mv/all"),
  podcasts: guest("djradio/hot/v1"),
  categoryPodcasts: guest("djradio/hot"),
  qualitySpecs: guest("song/music/detail/get"),
  tracks: covered("anon", "v3/song/detail", tracksContract),
  lyrics: guest("song/lyric/v1", "eapi"),
  relations: guest("link/page/parent/relation/construct/info"),
  wiki: guest("song/play/about/block/page"),
  similar: guest("v1/discovery/simiSong"),
  playback_url: read("user", "song/enhance/player/url/v1", "eapi"),
  playlist: covered("anon", "v6/playlist/detail", playlistContract),
  privatePlaylist: covered(
    "user",
    "v6/playlist/detail",
    privatePlaylistContract,
  ),
  intelligence: covered(
    "user",
    "playmode/intelligence/list",
    intelligenceContract,
  ),
  artist: guest("v1/artist/:id"),
  artistSongs: guest("v1/artist/songs"),
  artistAlbums: guest("artist/albums/:id", "eapi"),
  album: guest("v1/album/:id"),
  podcast: guest("djradio/v2/get"),
  programs: guest("dj/program/byradio"),
  episode: guest("dj/program/detail"),
  mv: guest("v1/mv/detail"),
  comments: guest("v2/resource/comments"),
  replies: guest("resource/comment/floor/get"),
  library: personal("user/playlist"),
  checkLiked: personal("song/like/check", "eapi"),
  savedArtists: personal("artist/sublist"),
  savedAlbums: personal("album/sublist"),
  savedPodcasts: personal("djradio/get/subed"),
  follows: personal("user/getfollows/:id"),
  cloud: personal("v1/cloud/get", "eapi"),
  dailyTracks: personal("v3/discovery/recommend/songs"),
  dailyPlaylists: personal("v1/discovery/recommend/resource"),
  fm: read("user", "v1/radio/get", "eapi"),
  history: personal("v1/play/record"),
  recentTracks: personal("play-record/song/list"),
  recentPlaylists: personal("play-record/playlist/list"),
  recentAlbums: personal("play-record/album/list"),
  recentPodcasts: personal("play-record/djradio/list"),
  savedMvs: personal("mv/sublist"),
  unread: personal("pl/count"),
  commentHistory: personal("comment/user/comment/history"),
  msgComments: personal("v1/user/comments/:id"),
  msgForwards: personal("forwards/get"),
  msgNotices: personal("msg/notices"),
  msgPrivateUsers: personal("msg/private/users"),
  msgPrivateHistory: personal("msg/private/history"),
  events: personal("v1/event/get"),
  cloudMatch: write("cloud/user/song/match"),
  cloudDelete: write("cloud/del"),
  playlistPublic: write("playlist/update/privacy", "eapi"),
  nosAlloc: write("nos/token/alloc"),
  cover: write("playlist/cover/update"),
  avatar: write("user/avatar/upload/v1", "eapi"),
  cloudCheck: personal("cloud/upload/check", "eapi"),
  cloudInfo: write("upload/cloud/info/v2", "eapi"),
  cloudPublish: write("cloud/pub/v2", "eapi"),
  likeResource: write("resource/like"),
  unlikeResource: write("resource/unlike"),
  create: write("playlist/create"),
  rename: write("playlist/update/name"),
  description: write("playlist/desc/update"),
  tags: write("playlist/tags/update"),
  removePlaylist: write("playlist/remove"),
  recover: write("playlist/recover"),
  order: write("playlist/order/update", "eapi"),
  editTracks: write("playlist/manipulate/tracks", "eapi"),
  like: write("song/like", "eapi", true),
  subscribePlaylist: write("playlist/subscribe"),
  unsubscribePlaylist: write("playlist/unsubscribe"),
  followUser: write("user/follow/:id"),
  unfollowUser: write("user/delfollow/:id"),
  subscribeArtist: write("artist/sub"),
  unsubscribeArtist: write("artist/unsub"),
  subscribeAlbum: write("album/sub"),
  unsubscribeAlbum: write("album/unsub"),
  subscribeMv: write("mv/sub"),
  unsubscribeMv: write("mv/unsub"),
  subscribePodcast: write("djradio/sub"),
  unsubscribePodcast: write("djradio/unsub"),
  dislike: write("v2/discovery/recommend/dislike"),
  trash: write("radio/trash/add"),
  likeComment: write("v1/comment/like"),
  unlikeComment: write("v1/comment/unlike"),
} as const satisfies Record<string, unknown> & {
  [K in Covered]: CoveredRead<K>;
};
export function resolveRead(
  lane: "anon" | "user",
  channel: Channel,
  path: string,
) {
  return Object.entries(endpoints).find(
    ([, s]) =>
      "contract" in s &&
      s.lane === lane &&
      s.channel === channel &&
      s.path === path,
  )?.[0];
}
export type Endpoint = keyof typeof endpoints;
export type BusinessEndpoint<L extends "anon" | "user"> = {
  [K in Endpoint]: (typeof endpoints)[K] extends { lane: L; auth: false }
    ? K
    : never;
}[Endpoint];
export type Input = Readonly<
  Record<string, string | number | boolean | readonly string[]>
>;
