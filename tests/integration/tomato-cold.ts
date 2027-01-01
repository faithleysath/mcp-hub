import { handleGetDirectory } from "../../servers/tomato-novel/tools/public/book-chapter";
import type { TomatoToolContext } from "../../servers/tomato-novel/ports";
import { meter } from "../support/d1";
import { directoryRows, evidence } from "../support/scale";

import { WorkerEntrypoint } from "cloudflare:workers";

export default class TomatoFixture extends WorkerEntrypoint<
  Record<string, D1Database>
> {
  // One RPC per execution, even for batches of hundreds of bound statements.
  async execute(
    binding: string,
    method: "batch" | "first" | "run" | "all",
    queries: [string, unknown[]][],
    column?: string,
  ) {
    const db = this.env[binding]!;
    const statements = queries.map(([sql, args]) => {
      const statement = db.prepare(sql);
      return args.length ? statement.bind(...args) : statement;
    });
    if (method === "batch") return db.batch(statements);
    const statement = statements[0]!;
    if (method === "first")
      return column === undefined ? statement.first() : statement.first(column);
    return statement[method]();
  }

  override async fetch(req: Request) {
    const { book_id, n, now } = await req.json<{
      book_id: string;
      n: number;
      now: number;
    }>();
    const m = meter(
      this.env["N" + n]!,
      evidence("scale directory", n, 0, "sync", 0),
      ["tomato_chapters"],
    );
    const ctx = {
      db: m.db,
      now: () => now,
      signal: req.signal,
      api: {
        pub: {
          directory: async () => ({
            items: directoryRows(n),
            tocMd5: "synthetic",
            trace: [],
          }),
        },
      },
    } as unknown as TomatoToolContext;
    const page = await handleGetDirectory({ mode: "toc", book_id }, ctx);
    await m.explain();
    return Response.json({ page, cost: m.cost });
  }
}
