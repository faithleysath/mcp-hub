import { migrations } from "../migrations";
import { it, expect } from "vitest";
import { DatabaseSync } from "node:sqlite";
it("upgrades history without counting completed events twice", () => {
  const db = new DatabaseSync(":memory:");
  const [init, ...upgrades] = migrations("DB");
  if (!init) throw Error("Missing initial migration");
  db.exec(init);
  db.exec(
    "INSERT INTO usage_events VALUES('a','t','c','workers_ai','m',3,'tokens',1,'started',NULL,'{}',1); UPDATE usage_events SET status='ok'",
  );
  const rows = () =>
    ["usage_events", "usage_daily"].map((t) =>
      db.prepare("SELECT * FROM " + t).all(),
    );
  const before = rows();
  for (const sql of upgrades) db.exec(sql);
  expect(rows()).toEqual(before);
  const ddl = String(
    db.prepare("SELECT sql FROM sqlite_master WHERE name='usage_events'").get()
      ?.sql,
  );
  const allowed = /CHECK\s*\(\s*provider\s+IN\s*\(([^)]+)\)/i.exec(ddl)?.[1];
  expect(
    allowed
      ?.split(",")
      .map((x) => x.trim().slice(1, -1))
      .sort(),
  ).toEqual(["elevenlabs", "hk_media", "r2", "workers_ai"]);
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
