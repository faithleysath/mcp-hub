import { Buffer } from "node:buffer";
import { createCipheriv } from "node:crypto";
import { deflateSync } from "node:zlib";

const size = 2048,
  bins = 1025,
  hop = 160;
const window = Float32Array.from(
  { length: size },
  (_, i) => 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (size - 1)),
);
const cos = Float32Array.from({ length: size / 2 }, (_, i) =>
  Math.cos((2 * Math.PI * i) / size),
);
const sin = Float32Array.from(
  cos,
  (_, i) => -Math.sin((2 * Math.PI * i) / size),
);
const reverse = Uint16Array.from(window, (_, i) => {
  let x = 0;
  for (let bit = 1; bit < size; bit *= 2) {
    x = x * 2 + (i & 1);
    i >>= 1;
  }
  return x;
});
function spectrum(pcm: Float32Array, frames: number) {
  const real = new Float32Array(size),
    imag = new Float32Array(size),
    levels = new Float32Array(frames * bins);
  let sum = 0;
  for (let t = 0; t < frames; t++) {
    imag.fill(0);
    for (let i = 0; i < size; i++)
      real[reverse[i]!] = pcm[t * hop + i]! * window[i]!;
    for (let half = 1; half < size; half *= 2) {
      const step = size / (2 * half);
      for (let start = 0; start < size; start += 2 * half)
        for (let i = start, k = 0; i < start + half; i++, k += step) {
          const j = i + half,
            a = real[j]!,
            b = imag[j]!,
            x = a * cos[k]! - b * sin[k]!,
            y = a * sin[k]! + b * cos[k]!;
          real[j] = real[i]! - x;
          imag[j] = imag[i]! - y;
          real[i] = real[i]! + x;
          imag[i] = imag[i]! + y;
        }
    }
    for (let i = 0; i < bins; i++) {
      const power = real[i]! ** 2 + imag[i]! ** 2;
      sum += levels[t * bins + i] = Math.log(Math.sqrt(Math.max(power, 1e-30)));
    }
  }
  const mean = sum / levels.length;
  for (let i = 0; i < levels.length; i++) levels[i] = levels[i]! - mean;
  return levels;
}
export function fingerprint(pcm: Float32Array) {
  const frames = 1 + Math.floor((pcm.length - size) / hop),
    levels = spectrum(pcm, frames);
  const peaks: number[] = [];
  function stronger(
    t: number,
    f: number,
    height: number,
    width: number,
    v: number,
  ) {
    for (
      let y = Math.max(0, t - height);
      y <= Math.min(frames - 1, t + height);
      y++
    ) {
      const end = y * bins + Math.min(bins - 1, f + width);
      for (let i = y * bins + Math.max(0, f - width); i <= end; i++)
        if (levels[i]! > v) return true;
    }
    return false;
  }
  for (let f = 25; f < bins - 1; f++)
    for (let t = 1; t < frames - 1; t++) {
      const index = t * bins + f,
        v = levels[index]!;
      if (v <= 0 || stronger(t, f, 1, 1, v)) continue;
      let sum = 0,
        count = 0;
      for (let y = Math.max(0, t - 5); y <= Math.min(frames - 1, t + 5); y++)
        for (let x = f - 10; x <= Math.min(bins - 1, f + 10); x++) {
          sum += levels[y * bins + x]!;
          count++;
        }
      const mean = sum / count;
      if ((mean > 2 || v - mean > 1) && !stronger(t, f, 8, 30, v))
        peaks.push(index);
      t++;
    }
  peaks.sort((a, b) => a - b);
  const version = "hyai_1.2.0_client_1.0.0";
  const data = Buffer.alloc(79 + peaks.length * 12);
  data.writeUInt32LE(version.length, 0);
  data.write(version, 4);
  data.writeFloatLE(pcm.length / 8000, 35);
  data.write("FPVER", 39);
  data.writeUInt32LE(version.length, 44);
  data.write(version, 48);
  data.write("Peak", 71);
  data.writeUInt32LE(peaks.length, 75);
  let pos = 79;
  for (const index of peaks) {
    data.writeInt32LE(index % bins, pos);
    data.writeInt32LE(Math.floor(index / bins), pos + 4);
    data.writeFloatLE(levels[index]!, pos + 8);
    pos += 12;
  }
  const aes = createCipheriv(
    "aes-128-ecb",
    Buffer.from("4B97221F27F02907"),
    null,
  );
  return Buffer.concat([
    aes.update(deflateSync(data, { level: 6 })),
    aes.final(),
  ]).toString("base64");
}
