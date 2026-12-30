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
export const endpoints = {
  register: auth("anon", "register/anonimous"),
  qrStart: auth("anon", "login/qrcode/unikey"),
  qrPoll: auth("anon", "login/qrcode/client/login"),
  verify: auth("user", "w/nuser/account/get"),
  refresh: auth("user", "login/token/refresh"),
  search: guest("cloudsearch/pc"),
  suggest: guest("search/suggest/keyword"),
  hot: guest("search/hot"),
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
  tracks: guest("v3/song/detail", "eapi"),
  lyrics: guest("song/lyric/v1", "eapi"),
  wiki: guest("song/play/about/block/page"),
  similar: guest("v1/discovery/simiSong"),
  playback_url: read("user", "song/enhance/player/url/v1", "eapi"),
  playlist: guest("v6/playlist/detail", "eapi"),
  privatePlaylist: personal("v6/playlist/detail", "eapi"),
  intelligence: personal("playmode/intelligence/list", "eapi"),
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
  subscribeArtist: write("artist/sub"),
  unsubscribeArtist: write("artist/unsub"),
  subscribeAlbum: write("album/sub"),
  unsubscribeAlbum: write("album/unsub"),
  subscribePodcast: write("djradio/sub"),
  unsubscribePodcast: write("djradio/unsub"),
  dislike: write("v2/discovery/recommend/dislike"),
  trash: write("radio/trash/add"),
  likeComment: write("v1/comment/like"),
  unlikeComment: write("v1/comment/unlike"),
} as const;
export type Endpoint = keyof typeof endpoints;
export type BusinessEndpoint<L extends "anon" | "user"> = {
  [K in Endpoint]: (typeof endpoints)[K] extends { lane: L; auth: false }
    ? K
    : never;
}[Endpoint];
export type Input = Readonly<
  Record<string, string | number | boolean | readonly string[]>
>;
