import { createHash } from "node:crypto";
import { imageMime } from "../../../shared/files";
import { MusicError } from "../errors";
import type { NeteaseContext } from "../ports";
import { sendObject } from "../protocol/nos";
import { obj, rid, user } from "./common";

export async function uploadImage(
  c: NeteaseContext,
  id: string,
  signal: AbortSignal,
) {
  const u = user(c);
  const { file, bytes } = await c.readBytes(id, {
    maxBytes: 2 * 1024 * 1024,
    expectedKinds: ["image"],
  });
  const mime = imageMime(bytes);
  if (
    (mime !== "image/jpeg" && mime !== "image/png") ||
    file.mime_type !== mime ||
    bytes.length < 24
  )
    throw new MusicError("INVALID_MEDIA");
  const ext = mime === "image/jpeg" ? "jpg" : "png";
  const result = obj(
    obj(
      await u.api.request(
        "nosAlloc",
        {
          bucket: "yyimgs",
          ext,
          filename: "image." + ext,
          local: false,
          nos_product: 0,
          return_body: '{"code":200,"size":"$(ObjectSize)"}',
          type: "other",
        },
        signal,
      ),
    ).result,
  );
  const imgId = rid(result.docId);
  await u.checkBinding();
  await sendObject(result, bytes, mime, signal);
  return imgId;
}

function mp3Frame(bytes: Uint8Array) {
  let start = 0;
  if (bytes[0] === 73 && bytes[1] === 68 && bytes[2] === 51) {
    // ID3v2 stores tag length as four 7-bit integers.
    const size = bytes.subarray(6, 10);
    if (size.some((v) => v >= 128)) return false;
    start = 10 + size.reduce((n, v) => n * 128 + v, 0);
  }
  const layer = bytes[start + 1] ?? 0;
  const rate = bytes[start + 2] ?? 0;
  return (
    bytes.length >= start + 4 &&
    bytes[start] === 255 &&
    (layer & 0xe6) === 0xe2 &&
    (layer & 0x18) !== 8 &&
    rate >> 4 !== 0 &&
    rate >> 4 !== 15 &&
    (rate & 12) !== 12
  );
}
export async function uploadSong(
  c: NeteaseContext,
  id: string,
  metadata: {
    song?: string | undefined;
    artist?: string | undefined;
    album?: string | undefined;
  },
) {
  const u = user(c),
    signal = c.signal;
  const { file, bytes } = await c.readBytes(id, {
    maxBytes: 8 * 1024 * 1024,
    expectedKinds: ["audio"],
  });
  if (file.mime_type !== "audio/mpeg" || !mp3Frame(bytes))
    throw new MusicError("INVALID_MEDIA");
  const md5 = createHash("md5").update(bytes).digest("hex");
  const bitrate = "999000";
  const check = obj(
    await u.api.request(
      "cloudCheck",
      { bitrate, ext: "", length: bytes.length, md5, songId: "0", version: 1 },
      signal,
    ),
  );
  const songid = rid(check.songId);
  if (typeof check.needUpload !== "boolean")
    throw new MusicError("INVALID_RESPONSE");
  const song = file.name.replace(/\.mp3$/i, "") || "audio";
  const result = obj(
    obj(
      await u.api.request(
        "nosAlloc",
        {
          bucket: "jd-musicrep-privatecloud-audio-public",
          ext: "mp3",
          filename: song,
          local: false,
          nos_product: 3,
          type: "audio",
          md5,
        },
        signal,
      ),
    ).result,
  );
  const resourceId = rid(result.resourceId);
  if (check.needUpload) {
    await u.checkBinding();
    await sendObject(result, bytes, "audio/mpeg", signal, md5);
  }
  const info = obj(
    await u.api.request(
      "cloudInfo",
      {
        md5,
        songid,
        filename: file.name,
        song: metadata.song ?? song,
        artist: metadata.artist ?? "未知艺术家",
        album: metadata.album ?? "未知专辑",
        bitrate,
        resourceId,
      },
      signal,
    ),
  );
  const published = rid(info.songId);
  await u.api.request("cloudPublish", { songid: published }, signal);
  return published;
}
