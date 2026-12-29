// Static SELECT fragments only. Each key must be independent across batches.
export async function selectByIds<Row>(
  db: D1Database,
  ids: readonly (string | number)[],
  sql: {
    before: string;
    after?: string;
    prefix?: readonly unknown[];
    suffix?: readonly unknown[];
  },
): Promise<Row[]> {
  const { before, after = "", prefix = [], suffix = [] } = sql;
  const width = Math.min(80, 100 - prefix.length - suffix.length);
  if (width <= 0) throw new RangeError("D1 bind budget exhausted");
  const keys = [...new Set(ids)];
  const rows: Row[] = [];
  for (let i = 0; i < keys.length; i += width) {
    const batch = keys.slice(i, i + width);
    const result = await db
      .prepare(`${before} IN (${batch.map(() => "?").join(",")})${after}`)
      .bind(...prefix, ...batch, ...suffix)
      .all<Row>();
    rows.push(...result.results);
  }
  return rows;
}
