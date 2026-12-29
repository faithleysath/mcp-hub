import { atIndex } from "../../shared/indexed";
// ISO/IEC 18004 QR Code Model 2 encoder (Byte mode, error correction level M).
// Pure TypeScript, zero dependencies, with 4-module quiet zone and mask selection.

const RS_GROUPS_M: [number, number, number][][] = [
  [[1, 26, 16]],
  [[1, 44, 28]],
  [[1, 70, 44]],
  [[2, 50, 32]],
  [[2, 67, 43]],
  [[4, 43, 27]],
  [[4, 49, 31]],
  [
    [2, 60, 38],
    [2, 61, 39],
  ],
  [
    [3, 58, 36],
    [2, 59, 37],
  ],
  [
    [4, 69, 43],
    [1, 70, 44],
  ],
  [
    [1, 80, 50],
    [4, 81, 51],
  ],
  [
    [6, 58, 36],
    [2, 59, 37],
  ],
  [
    [8, 59, 37],
    [1, 60, 38],
  ],
  [
    [4, 64, 40],
    [5, 65, 41],
  ],
  [
    [5, 65, 41],
    [5, 66, 42],
  ],
  [
    [7, 73, 45],
    [3, 74, 46],
  ],
  [
    [10, 74, 46],
    [1, 75, 47],
  ],
  [
    [9, 69, 43],
    [4, 70, 44],
  ],
  [
    [3, 70, 44],
    [11, 71, 45],
  ],
  [
    [3, 67, 41],
    [13, 68, 42],
  ],
  [[17, 68, 42]],
  [[17, 74, 46]],
  [
    [4, 75, 47],
    [14, 76, 48],
  ],
  [
    [6, 73, 45],
    [14, 74, 46],
  ],
  [
    [8, 75, 47],
    [13, 76, 48],
  ],
  [
    [19, 74, 46],
    [4, 75, 47],
  ],
  [
    [22, 73, 45],
    [3, 74, 46],
  ],
  [
    [3, 73, 45],
    [23, 74, 46],
  ],
  [
    [21, 73, 45],
    [7, 74, 46],
  ],
  [
    [19, 75, 47],
    [10, 76, 48],
  ],
];
const ALIGN_POS: number[][] = [
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
  [6, 30, 54],
  [6, 32, 58],
  [6, 34, 62],
  [6, 26, 46, 66],
  [6, 26, 48, 70],
  [6, 26, 50, 74],
  [6, 30, 54, 78],
  [6, 30, 56, 82],
  [6, 30, 58, 86],
  [6, 34, 62, 90],
  [6, 28, 50, 72, 94],
  [6, 26, 50, 74, 98],
  [6, 30, 54, 78, 102],
  [6, 28, 54, 80, 106],
  [6, 32, 58, 84, 110],
  [6, 30, 58, 86, 114],
  [6, 34, 62, 90, 118],
  [6, 26, 50, 74, 98, 122],
  [6, 30, 54, 78, 102, 126],
  [6, 26, 52, 78, 104, 130],
];

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = atIndex(EXP, i - 255);
}

function gfMul(a: number, b: number): number {
  return a === 0 || b === 0
    ? 0
    : atIndex(EXP, atIndex(LOG, a) + atIndex(LOG, b));
}

function rsGeneratorPoly(degree: number): number[] {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array<number>(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j++) {
      next[j] = atIndex(next, j) ^ atIndex(poly, j);
      next[j + 1] =
        atIndex(next, j + 1) ^ gfMul(atIndex(poly, j), atIndex(EXP, i));
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data: number[], degree: number): number[] {
  const gen = rsGeneratorPoly(degree);
  const res = new Array<number>(degree).fill(0);
  for (const b of data) {
    const factor = b ^ atIndex(res, 0);
    res.shift();
    res.push(0);
    if (factor !== 0) {
      for (let i = 0; i < degree; i++)
        res[i] = atIndex(res, i) ^ gfMul(atIndex(gen, i + 1), factor);
    }
  }
  return res;
}

class BitBuffer {
  bits: number[] = [];
  push(val: number, len: number) {
    for (let i = len - 1; i >= 0; i--) this.bits.push((val >>> i) & 1);
  }
}

function getBit(v: number, i: number): boolean {
  return ((v >>> i) & 1) !== 0;
}

export function encodeQrMatrix(
  payload: string,
  opts: { version?: number; mask?: number } = {},
): boolean[][] {
  const bytes = new TextEncoder().encode(payload);
  if (!bytes.length || bytes.length > 4000)
    throw new Error("Invalid QR payload size");
  let version = opts.version ?? 0;
  if (!version) {
    for (let v = 1; v <= 30; v++) {
      const totalData = atIndex(RS_GROUPS_M, v - 1).reduce(
        (s, [count, , dat]) => s + count * dat,
        0,
      );
      const ccBits = v <= 9 ? 8 : 16;
      const capBits = totalData * 8 - 4 - ccBits;
      if (bytes.length * 8 <= capBits) {
        version = v;
        break;
      }
    }
  }
  if (!Number.isInteger(version) || version < 1 || version > 30)
    throw new Error("QR payload too long for supported versions");

  const groups = atIndex(RS_GROUPS_M, version - 1);
  const totalDataCodewords = groups.reduce(
    (s, [count, , dat]) => s + count * dat,
    0,
  );
  const capacityBits = totalDataCodewords * 8;
  const ccBits = version <= 9 ? 8 : 16;
  if (4 + ccBits + bytes.length * 8 > capacityBits)
    throw new Error("QR payload exceeds version capacity");

  const bb = new BitBuffer();
  bb.push(0b0100, 4);
  bb.push(bytes.length, ccBits);
  for (const b of bytes) bb.push(b, 8);
  const term = Math.min(4, capacityBits - bb.bits.length);
  bb.push(0, term);
  while (bb.bits.length % 8 !== 0) bb.bits.push(0);
  const dataCodewords: number[] = [];
  for (let i = 0; i < bb.bits.length; i += 8) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | atIndex(bb.bits, i + j);
    dataCodewords.push(b);
  }
  const pads = [0xec, 0x11];
  for (let i = 0; dataCodewords.length < totalDataCodewords; i++)
    dataCodewords.push(atIndex(pads, i & 1));

  const ecDegree = atIndex(groups, 0)[1] - atIndex(groups, 0)[2];
  const dataBlocks: number[][] = [];
  const ecBlocks: number[][] = [];
  let off = 0;
  for (const [count, , dat] of groups) {
    for (let c = 0; c < count; c++) {
      const chunk = dataCodewords.slice(off, off + dat);
      off += dat;
      dataBlocks.push(chunk);
      ecBlocks.push(rsRemainder(chunk, ecDegree));
    }
  }
  const interleaved: number[] = [];
  const maxDataLen = Math.max(...dataBlocks.map((b) => b.length));
  for (let i = 0; i < maxDataLen; i++)
    for (const b of dataBlocks)
      if (i < b.length) interleaved.push(atIndex(b, i));
  for (let i = 0; i < ecDegree; i++)
    for (const b of ecBlocks) interleaved.push(atIndex(b, i));

  const size = 17 + 4 * version;
  const modules: boolean[][] = Array.from({ length: size }, () =>
    new Array<boolean>(size).fill(false),
  );
  const isFunc: boolean[][] = Array.from({ length: size }, () =>
    new Array<boolean>(size).fill(false),
  );
  const setFunc = (x: number, y: number, dark: boolean) => {
    atIndex(modules, y)[x] = dark;
    atIndex(isFunc, y)[x] = true;
  };

  for (let i = 0; i < size; i++) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }
  drawFinder(3, 3);
  drawFinder(size - 4, 3);
  drawFinder(3, size - 4);

  const pos = atIndex(ALIGN_POS, version - 1);
  const last = pos.length - 1;
  for (let i = 0; i < pos.length; i++)
    for (let j = 0; j < pos.length; j++) {
      if (
        (i === 0 && j === 0) ||
        (i === 0 && j === last) ||
        (i === last && j === 0)
      )
        continue;
      drawAlign(atIndex(pos, i), atIndex(pos, j));
    }

  drawFormat(0, true);
  drawVersion();

  let bitIdx = 0;
  const totalBits = interleaved.length * 8;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      const upward = ((right + 1) & 2) === 0;
      const y = upward ? size - 1 - vert : vert;
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        if (!atIndex(isFunc, y)[x]) {
          atIndex(modules, y)[x] =
            bitIdx < totalBits
              ? ((atIndex(interleaved, bitIdx >>> 3) >>> (7 - (bitIdx & 7))) &
                  1) !==
                0
              : false;
          bitIdx++;
        }
      }
    }
  }

  function maskBit(mask: number, r: number, c: number): boolean {
    switch (mask) {
      case 0:
        return (r + c) % 2 === 0;
      case 1:
        return r % 2 === 0;
      case 2:
        return c % 3 === 0;
      case 3:
        return (r + c) % 3 === 0;
      case 4:
        return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
      case 5:
        return ((r * c) % 2) + ((r * c) % 3) === 0;
      case 6:
        return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
      default:
        return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    }
  }

  function applyMask(mask: number) {
    for (let r = 0; r < size; r++)
      for (let c = 0; c < size; c++)
        if (!atIndex(isFunc, r)[c] && maskBit(mask, r, c))
          atIndex(modules, r)[c] = !atIndex(modules, r)[c];
  }

  let bestMask = opts.mask ?? 0;
  if (opts.mask === undefined) {
    let bestPenalty = Infinity;
    for (let m = 0; m < 8; m++) {
      applyMask(m);
      drawFormat(m, false);
      const p = penalty();
      if (p < bestPenalty) {
        bestPenalty = p;
        bestMask = m;
      }
      applyMask(m);
    }
  }
  applyMask(bestMask);
  drawFormat(bestMask, false);

  const quiet = 4;
  const outSize = size + quiet * 2;
  return Array.from({ length: outSize }, (_, r) =>
    Array.from({ length: outSize }, (_, c) => {
      const mr = r - quiet,
        mc = c - quiet;
      if (mr < 0 || mc < 0 || mr >= size || mc >= size) return false;
      return atIndex(atIndex(modules, mr), mc);
    }),
  );

  function drawFinder(cx: number, cy: number) {
    for (let dy = -4; dy <= 4; dy++)
      for (let dx = -4; dx <= 4; dx++) {
        const x = cx + dx,
          y = cy + dy;
        if (x < 0 || y < 0 || x >= size || y >= size) continue;
        const d = Math.max(Math.abs(dx), Math.abs(dy));
        setFunc(x, y, d <= 3 && d !== 2);
      }
  }

  function drawAlign(cx: number, cy: number) {
    for (let dy = -2; dy <= 2; dy++)
      for (let dx = -2; dx <= 2; dx++)
        setFunc(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
  }

  function drawFormat(mask: number, reserveOnly: boolean) {
    const data = mask;
    let rem = data;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    const bits = ((data << 10) | rem) ^ 0x5412;
    const put = (x: number, y: number, bit: boolean) => {
      if (reserveOnly) atIndex(isFunc, y)[x] = true;
      else setFunc(x, y, bit);
    };
    for (let i = 0; i <= 5; i++) put(8, i, getBit(bits, i));
    put(8, 7, getBit(bits, 6));
    put(8, 8, getBit(bits, 7));
    put(7, 8, getBit(bits, 8));
    for (let i = 9; i < 15; i++) put(14 - i, 8, getBit(bits, i));
    for (let i = 0; i < 8; i++) put(size - 1 - i, 8, getBit(bits, i));
    for (let i = 8; i < 15; i++) put(8, size - 15 + i, getBit(bits, i));
    if (!reserveOnly) setFunc(8, size - 8, true);
    else atIndex(isFunc, size - 8)[8] = true;
  }

  function drawVersion() {
    if (version < 7) return;
    let rem = version;
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    const bits = (version << 12) | rem;
    for (let i = 0; i < 18; i++) {
      const bit = getBit(bits, i);
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFunc(a, b, bit);
      setFunc(b, a, bit);
    }
  }

  function penalty(): number {
    let score = 0;
    for (let y = 0; y < size; y++) {
      let run = 1;
      for (let x = 1; x < size; x++) {
        if (atIndex(modules, y)[x] === atIndex(modules, y)[x - 1]) {
          run++;
          if (run === 5) score += 3;
          else if (run > 5) score++;
        } else run = 1;
      }
    }
    for (let x = 0; x < size; x++) {
      let run = 1;
      for (let y = 1; y < size; y++) {
        if (atIndex(modules, y)[x] === atIndex(modules, y - 1)[x]) {
          run++;
          if (run === 5) score += 3;
          else if (run > 5) score++;
        } else run = 1;
      }
    }
    for (let y = 0; y < size - 1; y++)
      for (let x = 0; x < size - 1; x++) {
        const v = atIndex(modules, y)[x];
        if (
          v === atIndex(modules, y)[x + 1] &&
          v === atIndex(modules, y + 1)[x] &&
          v === atIndex(modules, y + 1)[x + 1]
        )
          score += 3;
      }
    const targetA = [
      true,
      false,
      true,
      true,
      true,
      false,
      true,
      false,
      false,
      false,
      false,
    ];
    const targetB = [
      false,
      false,
      false,
      false,
      true,
      false,
      true,
      true,
      true,
      false,
      true,
    ];
    const eq = (row: boolean[], s: number, t: boolean[]) => {
      for (let k = 0; k < 11; k++) if (row[s + k] !== t[k]) return false;
      return true;
    };
    for (let y = 0; y < size; y++) {
      const row = atIndex(modules, y);
      for (let x = 0; x <= size - 11; x++)
        if (eq(row, x, targetA) || eq(row, x, targetB)) score += 40;
    }
    for (let x = 0; x < size; x++) {
      const col = modules.map((r) => atIndex(r, x));
      for (let y = 0; y <= size - 11; y++)
        if (eq(col, y, targetA) || eq(col, y, targetB)) score += 40;
    }
    let dark = 0;
    for (const row of modules) for (const m of row) if (m) dark++;
    score += Math.floor(Math.abs((dark * 100) / (size * size) - 50) / 5) * 10;
    return score;
  }
}
