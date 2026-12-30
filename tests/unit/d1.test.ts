import { it, expect } from "vitest";
import { fixture } from "./db";
import { limitedDb } from "./limited-db";
import { selectByIds } from "../../shared/d1";

it.each([0, 1, 99, 100, 101, 485, 2000])(
  "binds %i distinct IDs within D1 budget",
  async (n) => {
    const { DB, db } = fixture();
    const sizes: number[] = [];
    const limited = limitedDb(DB, sizes);
    const ids = Array.from({ length: n }, (_, i) => i);
    db.exec("CREATE TABLE keys(id INTEGER PRIMARY KEY)");
    for (const id of ids) db.prepare("INSERT INTO keys VALUES(?)").run(id);
    const rows = await selectByIds<{ id: number }>(limited, [...ids, ...ids], {
      before: "SELECT id FROM keys WHERE id >= ? AND id",
      prefix: [0],
      after: " AND id < ?" + " AND ?=1".repeat(23),
      suffix: [n, ...Array(23).fill(1)],
    });
    expect(rows.map((r) => r.id)).toEqual(ids);
    expect(sizes).toHaveLength(Math.ceil(n / 75));
    expect(sizes.every((size) => size <= 100)).toBe(true);
    if (n >= 75) expect(sizes[0]).toBe(100);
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
    const rows = await selectByIds<{ id: number }>(limitedDb(DB), ids, {
      before: "SELECT id FROM keys WHERE id",
      after: " ORDER BY id DESC",
    });
    const index = new Map(rows.map((x) => [x.id, x.id]));
    expect(ids.map((id) => index.get(id))).toEqual([2, undefined, 4, 2]);
  } finally {
    db.close();
  }
});
it("rejects an exhausted budget before preparing SQL and detects a raw overbind", async () => {
  const { DB, db } = fixture();
  const limited = limitedDb(DB);
  expect(() => limited.prepare("SELECT ?").bind(...Array(101))).toThrow(
    /too many SQL variables/,
  );
  await expect(
    selectByIds(limited, [1], { before: "invalid", prefix: Array(100) }),
  ).rejects.toThrow(/budget/);
  db.close();
});
