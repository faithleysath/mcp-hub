import { z } from "zod";
import { playlistTagSchema } from "../../../servers/netease-music/constants";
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
  ackWire,
  playlistRow,
  jsonString,
} from "./primitives";

const w = domain("mutations");
const ack = { scenario: "acknowledged" as const, quirks: ["NQ-10"] };
const byId = o({ id });
const idsJson = o({ ids: jsonString });
const mvArgs = o({ mvId: id, mvIds: jsonString });
const artistArgs = o({ artistId: id, artistIds: jsonString });
const podArgs = o({ rid: id });
const threadArgs = o({ threadId: text });
const commentReact = o({ threadId: text, commentId: id });
const dataFlagWire = o({ code: ok, data: bool.optional() });

export const mutationSpecs = [
  w(
    "cloudMatch",
    o({ userId: id, songId: id, adjustSongId: id }),
    o({
      code: ok,
      data: bool.optional(),
      matchData: o({ songId: id.optional() }).optional(),
    }),
  ),
  w(
    "cloudDelete",
    o({ songIds: list(id).min(1) }),
    dataFlagWire,
  ),
  w("playlistPublic", o({ id, privacy: lit(0) }), ackWire, ack),
  w(
    "nosAlloc",
    o({
      bucket: text,
      ext: text,
      filename: text,
      local: bool,
      nos_product: n,
      type: z.enum(["other", "audio"]),
    }),
    z.union([
      o({ code: ok, result: o({ objectKey: text, docId: id }) }),
      o({ code: ok, result: o({ objectKey: text, resourceId: id }) }),
    ]),
    { quirks: ["NQ-02", "NQ-10"] },
  ),
  w("cover", o({ id, coverImgId: id }), ackWire, ack),
  w("avatar", o({ imgid: id }), ackWire, ack),
  w(
    "cloudInfo",
    o({
      md5: text,
      songid: id,
      filename: text,
      song: text,
      artist: text,
      album: text,
      bitrate: text,
      resourceId: id,
    }),
    o({ code: ok, songId: id }),
  ),
  w("cloudPublish", o({ songid: id }), ackWire, ack),
  w("likeResource", threadArgs, ackWire, ack),
  w("unlikeResource", threadArgs, ackWire, ack),
  w(
    "create",
    o({ name: text, privacy: z.union([lit(0), lit(10)]), type: lit("NORMAL") }),
    o({ code: ok, id: id.optional(), playlist: playlistRow }),
  ),
  w("rename", o({ id, name: text }), ackWire, ack),
  w("description", o({ id, desc: str }), ackWire, ack),
  w(
    "tags",
    o({
      id,
      tags: list(playlistTagSchema).max(3).describe("Joined with ';' in transport"),
    }),
    ackWire,
    { scenario: "acknowledged", quirks: ["NQ-08", "NQ-10"] },
  ),
  w("removePlaylist", idsJson, ackWire, ack),
  w("recover", idsJson, ackWire, ack),
  w("order", idsJson, ackWire, ack),
  w(
    "editTracks",
    o({
      pid: id,
      op: z.enum(["add", "del", "update"]),
      trackIds: jsonString,
      imme: lit("true"),
    }),
    o({
      code: ok,
      body: o({ code: ok }).optional(),
    }),
    { scenario: "acknowledged", quirks: ["NQ-10"] },
  ),
  w(
    "like",
    o({ trackId: id, like: bool, time: lit(3), alg: lit("itembased") }),
    ackWire,
    { scenario: "acknowledged", quirks: ["NQ-01", "NQ-10"] },
  ),
  w("subscribePlaylist", byId, ackWire, ack),
  w("unsubscribePlaylist", byId, ackWire, ack),
  w("followUser", byId, dataFlagWire, ack),
  w("unfollowUser", byId, dataFlagWire, ack),
  w("subscribeArtist", artistArgs, ackWire, ack),
  w("unsubscribeArtist", artistArgs, ackWire, ack),
  w("subscribeAlbum", byId, ackWire, ack),
  w("unsubscribeAlbum", byId, ackWire, ack),
  w("subscribeMv", mvArgs, ackWire, ack),
  w("unsubscribeMv", mvArgs, ackWire, ack),
  w("subscribePodcast", podArgs, ackWire, ack),
  w("unsubscribePodcast", podArgs, ackWire, ack),
  w("dislike", o({ resId: id, resType: lit(4), sceneType: lit(1) }), ackWire, ack),
  w("trash", o({ songId: id }), ackWire, ack),
  w("likeComment", commentReact, ackWire, ack),
  w("unlikeComment", commentReact, ackWire, ack),
];
