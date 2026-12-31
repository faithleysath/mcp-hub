import { Buffer } from "node:buffer";
import { MusicError } from "../errors";

export function sample(
  rate: number,
  channels: number,
  frames: number,
  offset: number,
  duration: number,
  read: (i: number) => number,
) {
  if (![1, 2].includes(channels) || rate < 8000 || rate > 192000)
    throw new MusicError("BAD_AUDIO");
  const first = Math.round(offset * rate);
  if (frames - first < duration * rate) throw new MusicError("SHORT_AUDIO");
  const mono = (i: number) =>
    channels === 1 ? read(i) : (read(2 * i) + read(2 * i + 1)) / 2;
  return Float32Array.from({ length: duration * 8000 }, (_, i) => {
    const x = first + (i * rate) / 8000,
      j = Math.floor(x),
      weight = x - j;
    return weight ? mono(j) * (1 - weight) + mono(j + 1) * weight : mono(j);
  });
}

export function encodeWav(samples: Float32Array) {
  const data = Buffer.alloc(44 + samples.length * 2);
  data.write("RIFF");
  data.writeUInt32LE(data.length - 8, 4);
  data.write("WAVEfmt ", 8);
  data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20);
  data.writeUInt16LE(1, 22);
  data.writeUInt32LE(8000, 24);
  data.writeUInt32LE(16000, 28);
  data.writeUInt16LE(2, 32);
  data.writeUInt16LE(16, 34);
  data.write("data", 36);
  data.writeUInt32LE(data.length - 44, 40);
  for (let i = 0; i < samples.length; i++)
    data.writeInt16LE(
      Math.min(32767, Math.round(samples[i]! * 32768)),
      44 + 2 * i,
    );
  return data;
}

export function wav(b: Buffer, offset: number, duration: number) {
  const bad = () => new MusicError("BAD_AUDIO");
  if (
    b.length < 44 ||
    b.toString("latin1", 8, 12) !== "WAVE" ||
    b.readUInt32LE(4) + 8 !== b.length
  )
    throw bad();
  let rate = 0,
    channels = 0,
    width = 0;
  for (let pos = 12; pos + 8 <= b.length;) {
    const name = b.toString("latin1", pos, pos + 4),
      size = b.readUInt32LE(pos + 4);
    pos += 8;
    if (pos + size > b.length) throw bad();
    if (name === "fmt ") {
      if (size < 16 || rate || b.readUInt16LE(pos) !== 1) throw bad();
      channels = b.readUInt16LE(pos + 2);
      rate = b.readUInt32LE(pos + 4);
      width = b.readUInt16LE(pos + 14) / 8;
      if (
        ![1, 2, 3, 4].includes(width) ||
        ![1, 2].includes(channels) ||
        b.readUInt16LE(pos + 12) !== channels * width ||
        b.readUInt32LE(pos + 8) !== rate * channels * width
      )
        throw bad();
    } else if (name === "data") {
      if (!rate || size % (width * channels)) throw bad();
      return sample(
        rate,
        channels,
        size / (width * channels),
        offset,
        duration,
        (i) =>
          width === 1
            ? (b[pos + i]! - 128) / 128
            : b.readIntLE(pos + i * width, width) / 2 ** (width * 8 - 1),
      );
    }
    pos += size + (size % 2);
  }
  throw bad();
}
