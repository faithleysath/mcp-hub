type Value = string | number | null | ArrayBuffer | Uint8Array;
class Query {
  constructor(
    readonly text: string,
    readonly params: readonly Value[],
  ) {}

  prepare(db: D1Database) {
    const statement = db.prepare(this.text);
    return this.params.length ? statement.bind(...this.params) : statement;
  }
}

export function sql(parts: TemplateStringsArray, ...values: (Value | Query)[]) {
  let text = parts[0]!;
  const params: Value[] = [];
  for (const [i, value] of values.entries()) {
    if (value instanceof Query) {
      text += value.text;
      params.push(...value.params);
    } else {
      text += "?";
      params.push(value);
    }
    text += parts[i + 1];
  }
  return new Query(text, params);
}

sql.list = (values: readonly (Value | Query)[]) => {
  const parts = values.map((value) => sql`${value}`);
  return new Query(
    parts.map((p) => p.text).join(","),
    parts.flatMap((p) => p.params),
  );
};

sql.identifier = (name: string) => {
  if (!/^[a-z][a-z0-9_]*$/.test(name)) throw Error("Invalid SQL identifier");
  return new Query(name, []);
};

// Static SELECT fragments only. Each key must be independent across batches.
export async function selectByIds<Row>(
  db: D1Database,
  ids: readonly (string | number)[],
  { before, after = sql`` }: { before: Query; after?: Query },
): Promise<Row[]> {
  const width = Math.min(80, 100 - before.params.length - after.params.length);
  if (width <= 0) throw new RangeError("D1 bind budget exhausted");
  const keys = [...new Set(ids)];
  const rows: Row[] = [];
  for (let i = 0; i < keys.length; i += width) {
    const batch = keys.slice(i, i + width);
    const result = await sql`${before} IN (${sql.list(batch)})${after}`
      .prepare(db)
      .all<Row>();
    rows.push(...result.results);
  }
  return rows;
}
