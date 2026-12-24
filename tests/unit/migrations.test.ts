import { it, expect } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
it("upgrades history without counting completed events twice", () => {
  const db = new DatabaseSync(":memory:");
  const migrate = (name: string) =>
    db.exec(readFileSync("gateway/migrations/" + name + ".sql", "utf8"));
  migrate("0001_init");
  db.exec(
    "INSERT INTO ai_cache VALUES('a','digest','{}',1,2); INSERT INTO usage_events VALUES('a','t','c','workers_ai','m',3,'tokens',1,'started',NULL,'{}',1); UPDATE usage_events SET status='ok'",
  );
  const rows = () =>
    ["ai_cache", "usage_events", "usage_daily"].map((t) =>
      db.prepare("SELECT * FROM " + t).all(),
    );
  const before = rows();
  migrate("0002_phase3");
  expect(rows()).toEqual(before);
  db.exec(
    "INSERT INTO usage_events VALUES('b','t','c','r2','class_a',1,'ops',NULL,'started',NULL,'{}',1); UPDATE usage_events SET status='ok'",
  );
  expect(rows()[2]).toHaveLength(2);
  db.close();
});
