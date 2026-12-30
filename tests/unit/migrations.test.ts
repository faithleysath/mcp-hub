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
  expect(db.prepare("SELECT * FROM app_accounts").all()).toEqual([]);
  expect(db.prepare("SELECT * FROM app_auth_sessions").all()).toEqual([]);
  expect(() => db.prepare("SELECT * FROM netease_cache")).toThrow();
  db.close();
});
it("preserves the pre-account OAuth grant and its revocation after upgrade", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const sql = migrations("DB"),
      index = sql.findIndex((s) => s.includes("CREATE TABLE app_accounts"));
    expect(index).toBeGreaterThan(0);
    db.exec(sql.slice(0, index).join("\n"));
    db.exec(
      "PRAGMA foreign_keys=ON;INSERT INTO oauth_clients VALUES('client',0,'test','[]','none',NULL,0);INSERT INTO oauth_grants VALUES('g','client','https://mcp.isok.dev/mcp/netease-music','mcp:use','','',0,9999999999999,NULL);INSERT INTO oauth_tokens VALUES('synthetic','g','access',9999999999999,NULL)",
    );
    db.exec(sql.slice(index).join("\n"));
    expect(
      db
        .prepare(
          "SELECT scope FROM oauth_grants JOIN oauth_tokens ON grant_id=id",
        )
        .get()?.scope,
    ).toBe("mcp:use");
    db.exec("DELETE FROM oauth_grants WHERE id='g'");
    expect(db.prepare("SELECT * FROM oauth_tokens").all()).toEqual([]);
  } finally {
    db.close();
  }
});
it("isolates business storage and enforces cache scope", () => {
  const db = new DatabaseSync(":memory:");
  for (const sql of migrations("NETEASE_DB")) db.exec(sql);
  for (const table of [
    "netease_app_state",
    "netease_cache",
    "netease_playlist_snapshots",
  ]) {
    const columns = db.prepare("PRAGMA table_info(" + table + ")").all();
    expect(columns.length).toBeGreaterThan(0);
    expect(columns.map((x) => x.name).join(" ")).not.toMatch(
      /cookie|credential|nmtid|token/i,
    );
  }
  expect(() => db.prepare("SELECT * FROM app_accounts")).toThrow();
  expect(() =>
    db.exec(
      "INSERT INTO netease_cache VALUES('user',0,'a','tracks','','[]','v',0,1)",
    ),
  ).toThrow();
  db.close();
});
