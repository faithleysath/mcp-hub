import { readFileSync } from "node:fs";
import { build } from "esbuild";
import type { Miniflare } from "miniflare";
import type TomatoFixture from "./tomato-cold";
const config = JSON.parse(readFileSync("gateway/wrangler.jsonc", "utf8"));
export const compatibility = {
  compatibilityDate: config.compatibility_date,
  compatibilityFlags: config.compatibility_flags,
};

export async function tomatoModule() {
  const bundle = await build({
    entryPoints: ["tests/integration/tomato-cold.ts"],
    external: ["cloudflare:*"],
    platform: "node",
    bundle: true,
    format: "esm",
    write: false,
  });
  return {
    type: "ESModule" as const,
    path: "cold.mjs",
    contents: bundle.outputFiles[0]!.text,
  };
}

export async function tomatoDb(mf: Miniflare, binding: string) {
  const worker = (await mf.getWorker()) as unknown as Pick<
    TomatoFixture,
    "execute"
  >;
  const db = await mf.getD1Database(binding);
  type Query = [string, unknown[]];
  const queries = new WeakMap<D1PreparedStatement, Query>();
  function prepare(sql: string, args: unknown[] = []) {
    const query: Query = [sql, args];
    const statement = {
      bind: (...values: unknown[]) => prepare(sql, values),
      first: (column?: string) =>
        worker.execute(binding, "first", [query], column),
      all: () => worker.execute(binding, "all", [query]),
      run: () => worker.execute(binding, "run", [query]),
      raw: (options?: { columnNames?: boolean }) => {
        const native = db.prepare(sql);
        const bound = args.length ? native.bind(...args) : native;
        return options?.columnNames
          ? bound.raw({ columnNames: true })
          : bound.raw();
      },
    } as D1PreparedStatement;
    queries.set(statement, query);
    return statement;
  }
  return {
    prepare,
    exec: (sql: string) => db.exec(sql),
    batch: (statements: D1PreparedStatement[]) =>
      worker.execute(
        binding,
        "batch",
        statements.map((s) => {
          const query = queries.get(s);
          if (!query) throw Error("Statement belongs to another D1 binding");
          return query;
        }),
      ),
  } as D1Database;
}
