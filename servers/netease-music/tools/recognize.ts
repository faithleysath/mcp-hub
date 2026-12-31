import { Buffer } from "node:buffer";
import { stripTags, adtsFrame, mp3Frame } from "../audio/frames";
import { fingerprint } from "../audio/fingerprint";
import { wav, encodeWav } from "../audio/pcm";
import { clipAac } from "../audio/aac";
import { MusicError } from "../errors";
import type { MusicHandlers } from "../tools";
import { arr, obj, int, str, rid, meta, optionalId } from "./common";

function formatOf(b: Buffer) {
  if (b.toString("latin1", 0, 4) === "RIFF") return "wav";
  if (b.toString("latin1", 4, 8) === "ftyp") return "m4a";
  if (adtsFrame(b)) return "aac";
  mp3Frame(b, 0);
  return "mp3";
}
export const recognize_track: MusicHandlers["recognize_track"] = async (
  a,
  c,
) => {
  const { bytes } = await c.readBytes(a.file_id, {
    maxBytes: 8 * 1024 * 1024,
    expectedKinds: ["audio", "binary"],
  });
  const b = stripTags(
    Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength),
  );
  const format = formatOf(b),
    offset = a.offset_sec ?? 0,
    duration = a.duration_sec ?? 6;
  const aac = format === "m4a" || format === "aac";
  const engine =
    !a.engine || a.engine === "auto"
      ? aac
        ? "unifymatch"
        : "fingerprint"
      : a.engine;
  if (aac && engine === "fingerprint") throw new MusicError("AUDIO_ENGINE");
  c.signal.throwIfAborted();
  const sessionId = crypto.randomUUID();
  const pcm = aac
    ? null
    : format === "wav"
      ? wav(b, offset, duration)
      : (await import("../audio/mp3")).mp3(b, offset, duration);
  const reply =
    engine === "fingerprint"
      ? await c.anon.request(
          engine,
          {
            duration,
            sessionId,
            algorithmCode: "shazam_v2",
            times: 1,
            decrypt: 1,
            rawdata: fingerprint(pcm!),
          },
          c.signal,
        )
      : await c.anon.request(
          engine,
          {
            duration,
            sessionId,
            queryId: crypto.randomUUID(),
            recordAudio: (pcm
              ? encodeWav(pcm)
              : await clipAac(b, offset, duration)
            ).toString("base64"),
            recordAudioFormat: pcm ? "WAV" : "AAC",
            recordType: 10,
            algorithmCode: "ASR",
            algorithmVer: "1.0.0",
            identifyTab: "0",
            sceneParams: JSON.stringify({ code: 2 }),
          },
          c.signal,
        );
  const data = obj(obj(reply).data);
  const results =
    data.result === null &&
    engine === "fingerprint" &&
    data.noMatchReason === 10
      ? []
      : arr(data.result);
  const matches = results.slice(0, 10).map((item) => {
    const row = obj(item),
      song = obj(row.song),
      name = str(song.name);
    if (!name) throw new MusicError("INVALID_RESPONSE");
    return {
      id: rid(song.id),
      name,
      artists: arr(song.artists)
        .slice(0, 12)
        .map((artist) => str(obj(artist).name))
        .filter(Boolean),
      album_id: optionalId(obj(song.album).id),
      artist_ids: arr(song.artists)
        .slice(0, 12)
        .flatMap((v) => optionalId(obj(v).id) ?? []),
      duration_ms: int(song.duration) ?? undefined,
      album: str(obj(song.album).name) || null,
      start_time_ms: int(row.startTime),
    };
  });
  return {
    ...meta("anon"),
    engine,
    format,
    offset_sec: offset,
    duration_sec: duration,
    no_match_reason: matches.length
      ? undefined
      : (int(data.noMatchReason) ?? undefined),
    matches,
  };
};
