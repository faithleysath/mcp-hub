type Pixel = { width: number; height: number; data: Uint8ClampedArray };
export function canvas(width: number, height: number): Pixel {
  return {
    width,
    height,
    data: new Uint8ClampedArray(width * height * 4).fill(255),
  };
}
export function resize(
  src: Pixel,
  w: number,
  h: number,
  x = 0,
  y = 0,
  sw = src.width,
  sh = src.height,
) {
  const out = canvas(w, h);
  if (x + sw > src.width || y + sh > src.height) throw Error();
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) {
      const pos =
        4 *
        ((y + Math.floor(((j + 0.5) * sh) / h)) * src.width +
          x +
          Math.floor(((i + 0.5) * sw) / w));
      for (let c = 0; c < 3; c++)
        out.data[4 * (j * w + i) + c] = src.data[pos + c];
    }
  return out;
}
export function timeline(index: number[]) {
  const t = index.slice(index[0] === 0 && index[1] === 0 ? 1 : 0);
  if (
    !t.length ||
    t.some((x, i) => !Number.isFinite(x) || x < 0 || x < t[i - 1])
  )
    throw Error();
  return t;
}
export function feature(img: Pixel, time: number) {
  const pixels = resize(img, 64, 36).data,
    hist = new Float32Array(64),
    rgb = [0, 0, 0];
  let edges = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    hist[
      (pixels[i] >> 6) * 16 + (pixels[i + 1] >> 6) * 4 + (pixels[i + 2] >> 6)
    ]++;
    let gradient = 0;
    for (let c = 0; c < 3; c++) {
      rgb[c] += pixels[i + c] / 2304;
      if (i >= 256 && i % 256)
        gradient +=
          Math.abs(pixels[i + c] - pixels[i + c - 4]) +
          Math.abs(pixels[i + c] - pixels[i + c - 256]);
    }
    if (gradient > 120) edges++;
  }
  return {
    time,
    img,
    pixels,
    hist,
    rgb,
    edge: edges / 2304,
    change: 0,
    cut: 0,
    pixel: 0,
    color: 0,
  };
}
type Frame = ReturnType<typeof feature>;
function diff(a: Frame, b: Frame) {
  let pixel = 0,
    color = 0;
  for (let i = 0; i < a.pixels.length; i += 4)
    if (
      Math.abs(a.pixels[i] - b.pixels[i]) +
        Math.abs(a.pixels[i + 1] - b.pixels[i + 1]) +
        Math.abs(a.pixels[i + 2] - b.pixels[i + 2]) >
      90
    )
      pixel++;
  for (let i = 0; i < 64; i++) color += Math.abs(a.hist[i] - b.hist[i]);
  return {
    pixel: pixel / 2304,
    color: color / 4608,
    change: (pixel + color / 2) / 4608,
  };
}
const round = (n: number) => +n.toFixed(3);
export function analyse(f: Frame[], count: number) {
  const n = f.length;
  for (let i = 1; i < n; i++) {
    Object.assign(f[i], diff(f[i - 1], f[i]));
  }
  for (let i = 1; i < n; i++) {
    // Two frames on each side: reward cross-boundary contrast, penalize within-side motion.
    const a = f[Math.max(0, i - 2)],
      b = f[i - 1],
      c = f[i],
      d = f[Math.min(n - 1, i + 1)];
    c.cut = Math.max(
      0,
      (diff(a, c).change + diff(a, d).change + c.change + diff(b, d).change) /
        4 -
        (b.change + d.change) / 2,
    );
  }
  const ranked = f.map((_, i) => i).sort((a, b) => f[b].cut - f[a].cut);
  const peaks = ranked
    .filter(
      (i) =>
        f[i].cut > 0.09 &&
        f[i].cut >= f[i - 1].cut &&
        f[i].cut > (f[i + 1]?.cut ?? 0),
    )
    .slice(0, 16);
  const stability = (i: number) =>
    f[i].change + (f[i + 1]?.change ?? f[i].change);
  const best = (a: number, b: number) => {
    let k = a;
    for (let i = a + 1; i < b; i++) if (stability(i) < stability(k)) k = i;
    return k;
  };
  const selected = new Set<number>();
  const add = (i: number) => {
    if (selected.size < count) selected.add(i);
  };
  add(best(0, Math.min(3, n)));
  add(best(Math.max(0, n - 3), n));
  for (const i of peaks.slice(0, Math.ceil(count / 2)))
    add(best(i, Math.min(i + 3, n)));
  const detail = ranked
    .slice()
    .sort((a, b) => f[b].edge - stability(b) - f[a].edge + stability(a));
  if (n > 3) add(detail[0]);
  while (selected.size < Math.min(count, n)) {
    const score = (i: number) =>
      Math.min(
        ...Array.from(selected, (j) => Math.abs(f[i].time - f[j].time)),
      ) /
      (1 + stability(i));
    add(
      ranked
        .filter((i) => !selected.has(i))
        .sort((a, b) => score(b) - score(a))[0],
    );
  }
  const layouts: Frame[] = [],
    cuts = [0, ...peaks.sort((a, b) => a - b)];
  const segments = cuts.map((i, k) => {
    const end = cuts[k + 1] ?? n,
      rep = f[best(i, end)];
    let label = layouts.findIndex((x) => diff(x, rep).change < 0.19);
    if (label < 0) label = layouts.push(rep) - 1;
    return {
      start: f[i].time,
      end: f[end]?.time ?? f[n - 1].time,
      layout: String.fromCharCode(65 + label),
    };
  });
  return {
    segments,
    peaks: peaks.map((i) => ({
      time: f[i].time,
      pixel: round(f[i].pixel),
      hist: round(f[i].color),
      score: round(f[i].cut),
    })),
    chosen: [...selected].sort((a, b) => a - b).map((i) => f[i]),
  };
}
const digits = [
  "75557",
  "26227",
  "71747",
  "71717",
  "55711",
  "74717",
  "74757",
  "71111",
  "75757",
  "75717",
  "02020",
];
export function sheet(f: Frame[], chosen: Frame[], w: number) {
  const h = (w * 9) / 16,
    W = 4 * w,
    H = 88 + Math.ceil(chosen.length / 4) * (h + 20);
  const out = canvas(W, H),
    data = out.data;
  const dot = (x: number, y: number, rgb: number[]) => {
    const pos = 4 * (y * W + x);
    for (let c = 0; c < 3; c++) data[pos + c] = rgb[c];
  };
  const stamp = (x: number, y: number, time: number) => {
    const str =
      Math.floor(time / 60) +
      ":" +
      String(Math.floor(time % 60)).padStart(2, "0");
    for (const ch of str) {
      const rows = digits[ch === ":" ? 10 : +ch];
      for (let j = 0; j < 5; j++)
        for (let i = 0; i < 3; i++)
          if (+rows[j] & (4 >> i))
            for (let k = 0; k < 4; k++)
              dot(x + 2 * i + (k % 2), y + 2 * j + (k >> 1), [15, 22, 28]);
      x += 9;
    }
  };
  const begin = f[0].time,
    span = f.at(-1)!.time - begin;
  let i = 0;
  for (let x = 0; x < W; x++) {
    while (i + 1 < f.length && f[i + 1].time <= begin + (x * span) / (W - 1))
      i++;
    for (let y = 0; y < 22; y++) dot(x, y, f[i].rgb);
    for (const key of ["change", "edge"] as const) {
      const y = 65 - Math.round(38 * f[i][key]);
      for (let j = 0; j < 3; j++)
        dot(x, y + j, key === "change" ? [246, 99, 12] : [12, 99, 207]);
    }
  }
  for (let j = 0; j <= 4; j++)
    stamp(Math.round((j * (W - 58)) / 4) + 4, 72, begin + (j * span) / 4);
  chosen.forEach(({ img, time }, j) => {
    const x = (j % 4) * w,
      y = 88 + Math.floor(j / 4) * (h + 20),
      tile = resize(img, w, h);
    for (let row = 0; row < h; row++)
      data.set(
        tile.data.subarray(row * w * 4, (row + 1) * w * 4),
        ((y + row) * W + x) * 4,
      );
    stamp(x + 5, y + h + 4, time);
  });
  return out;
}
export function dimensions(b: Buffer) {
  if (b.readUInt16BE() !== 0xffd8) throw Error();
  for (let i = 2; i + 9 < b.length;) {
    if (b[i] !== 255) throw Error();
    if ([192, 193, 194].includes(b[i + 1])) {
      const height = b.readUInt16BE(i + 5),
        width = b.readUInt16BE(i + 7);
      if (!width || !height || width * height > 16000000) throw Error();
      return { width, height };
    }
    i += 2 + b.readUInt16BE(i + 2);
  }
  throw Error();
}
