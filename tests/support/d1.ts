import type { DatabaseSync, SQLInputValue } from "node:sqlite";

function checkBind(args: unknown[]) {
  if (args.length > 100)
    throw Error(`D1_ERROR: too many SQL variables (${args.length})`);
}

export function sqliteD1(db: DatabaseSync, sizes?: number[]): D1Database {
  function prepare(sql: string) {
    const stmt = db.prepare(sql);
    function bind(...args: SQLInputValue[]) {
      checkBind(args);
      if (args.length) sizes?.push(args.length);
      const execute = () =>
        stmt.columns().length
          ? { success: true, results: stmt.all(...args) }
          : { success: true, results: [], meta: stmt.run(...args) };
      return {
        bind,
        execute,
        async first(col?: string) {
          const row = stmt.get(...args);
          return (col === undefined ? row : row?.[col]) ?? null;
        },
        all: async () => execute(),
        run: async () => execute(),
      };
    }
    return bind();
  }
  return {
    prepare,
    async batch(stmts: ReturnType<typeof prepare>[]) {
      db.exec("BEGIN");
      try {
        const results = stmts.map((s) => s.execute());
        db.exec("COMMIT");
        return results;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  } as unknown as D1Database;
}

export async function checkPlan(
  db: D1Database,
  sql: string,
  args: unknown[],
  tables: string[],
  repro: string,
) {
  let results: { detail: string }[];
  try {
    const stmt = db.prepare("EXPLAIN QUERY PLAN " + sql);
    results = (
      await (args.length ? stmt.bind(...args) : stmt).all<{ detail: string }>()
    ).results;
  } catch {
    throw Error(`EXPLAIN failed ${repro}`);
  }
  for (const { detail } of results) {
    const scan = /^SCAN (\w+)$/i.exec(detail)?.[1];
    if (!scan) continue;
    for (const table of tables) {
      const alias = new RegExp(
        `\\b(?:FROM|JOIN)\\s+${table}\\s+(?:AS\\s+)?${scan}\\b`,
        "i",
      );
      if (scan.toLowerCase() === table.toLowerCase() || alias.test(sql))
        throw Error(`${table} SCAN ${repro}`);
    }
  }
}

// Wrap only the handler's binding. Setup, evidence queries and EXPLAIN use the original binding.
export function meter(base: D1Database, repro: string, noScan: string[] = []) {
  const cost = { read: 0, written: 0 };
  function count(result: D1Result) {
    const { rows_read, rows_written } = result.meta ?? {};
    if (!Number.isSafeInteger(rows_read) || !Number.isSafeInteger(rows_written))
      throw Error(`missing D1 meta ${repro}`);
    cost.read += rows_read;
    cost.written += rows_written;
  }
  const native = new WeakMap<D1PreparedStatement, () => D1PreparedStatement>();
  const plans = new Map<string, unknown[]>();
  function prepare(sql: string) {
    const stmt = base.prepare(sql);
    function wrap(
      target: D1PreparedStatement,
      args: unknown[],
    ): D1PreparedStatement {
      function capture() {
        if (noScan.length) plans.set(sql, args);
        return target;
      }
      const proxy = new Proxy(target, {
        get(s, key) {
          if (key === "bind")
            return (...args: unknown[]) => {
              checkBind(args);
              return wrap(stmt.bind(...args), args);
            };
          if (key === "first")
            return async (col?: string) => {
              const row = (await proxy.all()).results[0];
              return (col === undefined ? row : row?.[col]) ?? null;
            };
          if (key === "all" || key === "run")
            return async () => {
              const result = await capture()[key]();
              count(result);
              return result;
            };
          return Reflect.get(s, key);
        },
      });
      native.set(proxy, capture);
      return proxy;
    }
    return wrap(stmt, []);
  }
  const db = {
    prepare,
    async batch(stmts: D1PreparedStatement[]) {
      const results = await base.batch(stmts.map((s) => native.get(s)!()));
      results.forEach(count);
      return results;
    },
  } as D1Database;
  return {
    db,
    cost,
    async explain() {
      for (const [sql, args] of plans)
        await checkPlan(base, sql, args, noScan, repro);
    },
  };
}
