import type { Buffer } from "node:buffer";
import { MusicError } from "../errors";

export function stripTags(bytes: Buffer<ArrayBuffer>) {
  let i = 0;
  while (bytes.toString("latin1", i, i + 3) === "ID3") {
    const version = bytes[i + 3]!,
      flags = bytes[i + 5]!;
    if (
      i + 10 > bytes.length ||
      version < 2 ||
      version > 4 ||
      bytes[i + 4] === 255 ||
      flags & (255 >> version)
    )
      throw new MusicError("BAD_AUDIO");
    let size = 0;
    for (let j = i + 6; j < i + 10; j++) {
      const n = bytes[j]!;
      if (n >= 128) throw new MusicError("BAD_AUDIO");
      size = size * 128 + n;
    }
    const end = i + 10 + size;
    if (end > bytes.length) throw new MusicError("BAD_AUDIO");
    if (flags & 16) {
      if (
        bytes.toString("latin1", end, end + 3) !== "3DI" ||
        !bytes.subarray(end + 3, end + 10).equals(bytes.subarray(i + 3, i + 10))
      )
        throw new MusicError("BAD_AUDIO");
      i = end + 10;
    } else i = end;
  }
  return bytes.subarray(i);
}

export function adtsFrame(b: Uint8Array) {
  if (b.length < 7 || b[0] !== 255 || (b[1]! & 0xf6) !== 0xf0) return false;
  const channels = ((b[2]! & 1) << 2) | (b[3]! >> 6);
  const length = ((b[3]! & 3) << 11) | (b[4]! << 3) | (b[5]! >> 5);
  return (
    ((b[2]! >> 2) & 15) <= 12 &&
    (channels === 1 || channels === 2) &&
    length > (b[1]! & 1 ? 7 : 9) &&
    length <= b.length
  );
}

const mpeg1 = [
  0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320,
];
const mpeg2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
export function mp3Frame(b: Uint8Array, i: number) {
  const h = b[i + 1]!,
    info = b[i + 2]!,
    version = (h >> 3) & 3;
  const rate = [44100, 48000, 32000][(info >> 2) & 3];
  const kbps = (version === 3 ? mpeg1 : mpeg2)[info >> 4];
  if (
    i + 4 > b.length ||
    b[i] !== 255 ||
    (h & 0xe6) !== 0xe2 ||
    version === 1 ||
    !rate ||
    !kbps
  )
    throw new MusicError("BAD_AUDIO");
  const hz = rate / (version === 3 ? 1 : version === 2 ? 2 : 4);
  const samples = version === 3 ? 1152 : 576;
  const end = i + Math.floor((samples * 125 * kbps) / hz) + ((info >> 1) & 1);
  if (end > b.length) throw new MusicError("BAD_AUDIO");
  return { end, hz, samples, channels: b[i + 3]! >> 6 === 3 ? 1 : 2 };
}
