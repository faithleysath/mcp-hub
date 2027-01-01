import { it, expect } from "vitest";
import { fixture } from "./db";
import { sqliteD1, checkPlan, meter } from "../support/d1";
import { within, bytes, mixed, shelfRows } from "../support/scale";
import { selectByIds, sql } from "../../shared/d1";

it("rejects only declared unindexed scans and distinguishes absent D1 metrics", async () => {
  const { db, DB } = fixture();
  try {
    db.exec(
      "CREATE TABLE large(id INTEGER PRIMARY KEY, label TEXT); CREATE TABLE config(v TEXT)",
    );
    const plan = (query: string) =>
      checkPlan(DB, query, ["synthetic"], ["large"], "repro");
    await expect(
      plan("SELECT * FROM large AS l WHERE l.label=?"),
    ).rejects.toThrow(/^large SCAN repro$/);
    await plan(
      "SELECT * FROM config CROSS JOIN json_each('[]') JOIN large l ON l.id=? ORDER BY config.v",
    );
    db.exec("CREATE INDEX labels ON large(label)");
    await plan("SELECT * FROM large WHERE label=?");
    await plan("SELECT label FROM large INDEXED BY labels WHERE label!=?");
    const measured = meter(DB, "repro");
    await expect(measured.db.prepare("SELECT 1").all()).rejects.toThrow(
      "missing D1 meta",
    );
  } finally {
    db.close();
  }
});

it("exposes unstable ties and rejects quadratic reads, oversized JSON and broken surrogate pairs", () => {
  const rows = shelfRows();
  const byTime = (a: (typeof rows)[number], b: (typeof rows)[number]) =>
    (b.modify_time ?? 0) - (a.modify_time ?? 0);
  const stable = (a: (typeof rows)[number], b: (typeof rows)[number]) =>
    byTime(a, b) || a.book_id.localeCompare(b.book_id);
  const order = (sort: typeof stable) =>
    rows
      .slice()
      .sort(sort)
      .map((x) => x.book_id);
  expect(order(byTime)).not.toEqual(order(stable));
  expect(order(stable)).toEqual(
    rows
      .slice()
      .reverse()
      .sort(stable)
      .map((x) => x.book_id),
  );
  const n = 500;
  expect(() => within(n * n, 5 * n + 199, "old")).toThrow();
  within(5 * n + 199, 5 * n + 199, "boundary");
  bytes(mixed, 9, "exact");
  expect(() => bytes(mixed, 8, "over")).toThrow();
  expect(() => bytes(mixed.slice(0, -1), 100, "split")).toThrow(/UTF-16/);
});

it("binds data in place and only expands controlled fragments", () => {
  const text = "a' ? --";
  const query = sql`SELECT ${text} WHERE ${sql.identifier("id")} IN (${sql.list([2, 3])}) AND ${sql`x=${null}`}`;
  expect(query.text).toBe("SELECT ? WHERE id IN (?,?) AND x=?");
  expect(query.params).toEqual([text, 2, 3, null]);
  expect(() => sql.identifier("id DESC")).toThrow();
});

it.each([0, 1, 99, 100, 101, 485, 2000])(
  "binds %i distinct IDs within D1 budget",
  async (n) => {
    const { db } = fixture();
    const sizes: number[] = [];
    const limited = sqliteD1(db, sizes);
    const ids = Array.from({ length: n }, (_, i) => i);
    db.exec("CREATE TABLE keys(id INTEGER PRIMARY KEY)");
    for (const id of ids) db.prepare("INSERT INTO keys VALUES(?)").run(id);
    const rows = await selectByIds<{ id: number }>(limited, [...ids, ...ids], {
      before: sql`SELECT id FROM keys WHERE id >= ${0} AND id`,
      after: sql` AND id < ${n} AND 1 IN (${sql.list(Array(23).fill(1))})`,
    });
    expect(rows.map((r) => r.id)).toEqual(ids);
    expect(sizes.every((size) => size <= 100)).toBe(true);
    db.close();
  },
);
it("maps unordered sparse rows to the requested order including duplicates", async () => {
  const { db, DB } = fixture();
  try {
    db.exec(
      "CREATE TABLE keys(id INTEGER PRIMARY KEY);INSERT INTO keys VALUES(2),(4)",
    );
    const ids = [2, 9, 4, 2];
    const rows = await selectByIds<{ id: number }>(DB, ids, {
      before: sql`SELECT id FROM keys WHERE id`,
      after: sql` ORDER BY id DESC`,
    });
    const index = new Map(rows.map((x) => [x.id, x.id]));
    expect(ids.map((id) => index.get(id))).toEqual([2, undefined, 4, 2]);
  } finally {
    db.close();
  }
});
it("rejects an exhausted budget before preparing SQL and detects a raw overbind", async () => {
  const { DB, db } = fixture();
  expect(() => DB.prepare("SELECT ?").bind(...Array(101))).toThrow(
    /too many SQL variables/,
  );
  await expect(
    selectByIds(DB, [1], { before: sql.list(Array(100).fill(0)) }),
  ).rejects.toThrow();
  db.close();
});
