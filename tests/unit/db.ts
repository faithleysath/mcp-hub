import { DatabaseSync } from "node:sqlite";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
const key =
  "mcp_live_" +
  randomBytes(6).toString("base64url") +
  "_" +
  randomBytes(24).toString("base64url");
export const auth = { "X-API-Key": key };
const schema = ["0001_init", "0002_phase3"]
  .map((name) => readFileSync("gateway/migrations/" + name + ".sql", "utf8"))
  .join("\n");
export function fixture() {
  const db = new DatabaseSync(":memory:");
  db.exec(schema);
  db.prepare(
    "INSERT INTO api_keys(id,label,key_prefix,key_hash,created_at) VALUES('k','test','test',?,0)",
  ).run(createHash("sha256").update(key).digest("hex"));
  const DB = {
    batch: (stmts: D1PreparedStatement[]) =>
      Promise.all(stmts.map((s) => s.run())),
    prepare(sql: string) {
      const stmt = db.prepare(sql);
      const bind = (...args: (string | number | null)[]) => ({
        bind,
        first: async (col?: string) => {
          const row = stmt.get(...args);
          return (col ? row?.[col] : row) ?? null;
        },
        all: async () => ({ results: stmt.all(...args) }),
        run: async () => ({ meta: stmt.run(...args) }),
      });
      return bind();
    },
  } as unknown as D1Database;
  return { db, DB };
}
