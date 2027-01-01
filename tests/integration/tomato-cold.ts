import { handleGetDirectory } from "../../servers/tomato-novel/tools/public/book-chapter";
import type { TomatoToolContext } from "../../servers/tomato-novel/ports";
import { meter } from "../support/d1";
import { directoryRows, evidence } from "../support/scale";

// Keep thousands of cold sync statements inside workerd, off the Node RPC bridge.
export default {
  async fetch(req: Request, env: Record<string, D1Database>) {
    const { book_id, n, now } = await req.json<{
      book_id: string;
      n: number;
      now: number;
    }>();
    const m = meter(
      env["N" + n]!,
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
  },
};
