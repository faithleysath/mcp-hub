export function limitedDb(baseDb: D1Database, sizes: number[] = []) {
  return {
    prepare(sql: string) {
      const stmt = baseDb.prepare(sql);
      return {
        bind(...args: unknown[]) {
          sizes.push(args.length);
          if (args.length > 100)
            throw new Error(
              `D1_ERROR: too many SQL variables (${args.length})`,
            );
          return stmt.bind(...args);
        },
        all: () => stmt.all(),
        first: () => stmt.first(),
        run: () => stmt.run(),
      };
    },
    batch: (stmts: unknown[]) => baseDb.batch(stmts as never[]),
  } as unknown as D1Database;
}
