import { it, expect } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
it("upgrades history without counting completed events twice", () => {
  const db = new DatabaseSync(":memory:");
  const migrate = (name: string) =>
    db.exec(readFileSync("gateway/migrations/" + name + ".sql", "utf8"));
  migrate("0001_init");
  db.exec(
    "INSERT INTO usage_events VALUES('a','t','c','workers_ai','m',3,'tokens',1,'started',NULL,'{}',1); UPDATE usage_events SET status='ok'",
  );
  const rows = () =>
    ["usage_events", "usage_daily"].map((t) =>
      db.prepare("SELECT * FROM " + t).all(),
    );
  const before = rows();
  migrate("0002_phase3");
  migrate("0003_garden_cleanup");
  expect(rows()).toEqual(before);
  expect(
    db
      .prepare(
        "SELECT count(*) n FROM sqlite_master WHERE name IN ('api_keys','ai_cache','runtime_config')",
      )
      .get()?.n,
  ).toBe(0);
  db.exec(
    "INSERT INTO usage_events VALUES('b','t','c','r2','class_a',1,'ops',NULL,'started',NULL,'{}',1); UPDATE usage_events SET status='ok'",
  );
  expect(rows()[1]).toHaveLength(2);
  db.close();
});
