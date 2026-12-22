import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
export function creditDB(limit = 100000) {
  const db = new DatabaseSync(":memory:");
  for (const name of ["0001_init", "0002_credits"])
    db.exec(readFileSync("gateway/migrations/" + name + ".sql", "utf8"));
  db.prepare("INSERT INTO runtime_config VALUES('ipLimit',?,0,'test')").run(
    String(limit),
  );
  return {
    prepare(q: string) {
      const sql = db.prepare(q);
      let args: any[] = [];
      return {
        bind(...v: any[]) {
          args = v;
          return this;
        },
        all() {
          return { results: sql.all(...args) };
        },
        run() {
          return sql.run(...args);
        },
      };
    },
    async batch(statements: any[]) {
      return statements.map((s) => s.all());
    },
  } as unknown as D1Database;
}
