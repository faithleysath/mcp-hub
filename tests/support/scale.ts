export const seed = 0x51a7;
function random() {
  let state = seed;
  return () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}
const id = (i: number) => String(9100000000000000000n + BigInt(i));
export const mixed = "测🧩";
export function shelfRows() {
  const rand = random();
  const rows = Array.from({ length: 454 }, (_, i) => ({
    book_id: id(i),
    modify_time: i % 69 || null,
    ...(i % 5 ? { serial_count: i + 1, group_name: "组" + (i % 4) } : {}),
  }));
  for (let i = rows.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [rows[i], rows[j]] = [rows[j]!, rows[i]!];
  }
  return rows;
}
export function directoryRows(n: number) {
  const rand = random();
  return Array.from({ length: n }, (_, i) => ({
    item_id: id(n * 10000 + i),
    title: i % 17 ? "同名" + Math.floor(rand() * 10) : "番外",
    order: i,
    stored: n - i + 10,
    version: i % 113 ? "v1" : `fallback-${i}-2`,
    ...(i % 3 ? { real_chapter_order: 3 * i + 4 } : {}),
    chapter_index: 2 * i + 6,
  }));
}
export function playlistRows() {
  const rand = random();
  return Array.from({ length: 2000 }, (_, i) => ({
    id: id(i),
    ...(i % 97 ? { at: 100 + i } : {}),
    match: rand() < 0.08,
  }));
}
export function evidence(
  filter: string,
  n: number,
  step: number,
  category: string,
  limit: number | string,
) {
  return `seed=${seed} n=${n} step=${step} category=${category} threshold=${limit} vitest run -t '${filter}'`;
}
export function within(actual: number, limit: number, why: string) {
  if (!(actual > 0 && actual <= limit))
    throw Error(`${why} actual=${actual} limit=${limit}`);
}
export function bytes(value: unknown, limit: number, why: string) {
  const json = JSON.stringify(value);
  JSON.parse(json, (_, v: unknown) => {
    if (typeof v === "string" && /[\ud800-\udfff]/u.test(v))
      throw Error(`invalid UTF-16 ${why}`);
    return v;
  });
  within(Buffer.byteLength(json), limit, why);
}
