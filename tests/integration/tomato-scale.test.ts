import { it, expect, vi, beforeAll, afterAll } from "vitest";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { compatibility } from "./harness";
import { buildSync } from "esbuild";
import { meter } from "../support/d1";
import {
  mixed,
  directoryRows,
  shelfRows,
  evidence,
  within,
} from "../support/scale";
import { migrate } from "../migrations";
import { handleListShelf } from "../../servers/tomato-novel/tools/user/shelf";
import { handleGetDirectory } from "../../servers/tomato-novel/tools/public/book-chapter";
import { handleGetProgress } from "../../servers/tomato-novel/tools/user/progress";
import type { TomatoToolContext } from "../../servers/tomato-novel/ports";

let mf: Miniflare;
beforeAll(async () => {
  mf = new Miniflare(
    convertV4MiniflareOptions({
      ...compatibility,
      modules: [
        {
          type: "ESModule",
          path: "cold.mjs",
          contents: buildSync({
            entryPoints: ["tests/integration/tomato-cold.ts"],
            platform: "node",
            bundle: true,
            format: "esm",
            write: false,
          }).outputFiles[0]!.text,
        },
      ],
      d1Databases: ["SCALE", "N500", "N1000", "N2000"],
    }),
  );
});
afterAll(async () => mf?.dispose());
const baseNow = Date.UTC(2027, 0, 4);
function makeCtx({
  db,
  pub = {},
  usr = {},
}: {
  db: D1Database;
  pub?: Record<string, unknown>;
  usr?: Record<string, unknown>;
}): TomatoToolContext {
  return {
    db,
    api: { pub, usr },
    signal: new AbortController().signal,
    now: () => baseNow,
  } as unknown as TomatoToolContext;
}

it("scale shelf traverses 454 books twice across 69 time buckets", async () => {
  const base = (await mf.getD1Database("SCALE")) as unknown as D1Database;
  await migrate(base, "TOMATO_DB");
  const rows = shelfRows();
  const expected = rows
    .slice()
    .sort(
      (a, b) =>
        (b.modify_time ?? 0) - (a.modify_time ?? 0) ||
        a.book_id.localeCompare(b.book_id),
    )
    .map((x) => x.book_id);
  expect(new Set(rows.map((r) => r.modify_time)).size).toBe(69);
  const shelfList = vi.fn(async () => ({
    json: { code: 0, data: { book_shelf_info_all: rows } },
    trace: [],
  }));
  await handleListShelf(
    { force_refresh: true, enrich: false },
    makeCtx({ db: base, usr: { shelfList } }),
  );
  const why = (step: number, limit: number) =>
    evidence("scale shelf", 454, step, "shelf", limit);
  const m = meter(base, why(0, 0), ["tomato_shelf", "tomato_chapters"]);
  const ctx = makeCtx({ db: m.db });
  for (let pass = 0; pass < 2; pass++) {
    const start = m.cost.read;
    for (let offset = 0; offset < 454; offset += 30) {
      const before = m.cost.read;
      const page = await handleListShelf({ offset, limit: 30 }, ctx);
      const step = pass * 16 + offset / 30;
      expect(
        page.items.map((x) => x.book_id),
        why(step, 30),
      ).toEqual(expected.slice(offset, offset + 30));
      expect(page.next_offset, why(step, 454)).toBe(
        offset + 30 < 454 ? offset + 30 : null,
      );
      within(m.cost.read - before, 1600, why(step, 1600));
    }
    console.info("shelf", pass, m.cost.read - start);
    within(m.cost.read - start, 15500, why(pass, 15500));
  }
  expect(m.cost.written).toBe(0);
  await m.explain();
  const failed = makeCtx({
    db: base,
    usr: {
      shelfList: async () => {
        throw Error("offline");
      },
    },
  });
  const stale = await handleListShelf({ force_refresh: true }, failed);
  expect(stale).toMatchObject({ stale: true, total: 454 });
  expect(stale.items.map((x) => x.book_id)).toEqual(expected.slice(0, 30));
  expect(
    await base
      .prepare("SELECT count(*) n FROM tomato_snapshots WHERE api_id='API-130'")
      .first("n"),
  ).toBe(0);
}, 15000);

it("scale directory measures cold sync and full published journeys", async () => {
  const previous = new Map<string, number>();
  for (const n of [500, 1000, 2000]) {
    const items = directoryRows(n),
      book_id = String(9000000000000000000n + BigInt(n));
    const why = (step: number, category: string, limit: number) =>
      evidence("scale directory", n, step, category, limit);
    const base = (await mf.getD1Database("N" + n)) as unknown as D1Database;
    await migrate(base, "TOMATO_DB");
    const m = meter(base, why(0, "SCAN", 0), ["tomato_chapters"]);
    const directory = vi.fn(async () => {
      throw Error("unexpected directory refresh");
    });
    const summaries = vi.fn(async (_: string, ids: string[]) => ({
      data: ids
        .map((item_id) => ({ item_id, summary: mixed + item_id }))
        .reverse(),
      trace: [],
    }));
    const ctx = makeCtx({ db: m.db, pub: { directory, summaries } });
    const slope = (name: string, value: number, limit: number) => {
      const cap = Math.min(limit, (previous.get(name) ?? Infinity) * 2.3);
      within(value, cap, why(0, name, cap));
      previous.set(name, value);
    };
    const response = await mf.dispatchFetch("https://fixture.test/", {
      method: "POST",
      body: JSON.stringify({ book_id, n, now: baseNow }),
    });
    expect(response.status).toBe(200);
    const cold = (await response.json()) as {
      page: unknown;
      cost: typeof m.cost;
    };
    expect(cold.page).toMatchObject({ total_chapters: n, returned: 50 });
    console.info("cold", n, cold.cost);
    // Cold sync reads 6004 / 18004 / 60004 rows on isolated D1 databases.
    const syncLimit = { 500: 6500, 1000: 19000, 2000: 62000 }[n]!;
    within(cold.cost.read, syncLimit, why(0, "sync", syncLimit));
    slope("writes", cold.cost.written, 6 * n);
    const other = String(BigInt(book_id) + 1n);
    await base
      .prepare(
        "INSERT INTO tomato_books(book_id,created_at,updated_at) VALUES(?,1,1)",
      )
      .bind(other)
      .run();
    await base
      .prepare(
        "UPDATE tomato_chapters SET chapter_order=?-chapter_order, book_id=CASE WHEN item_id=? THEN ? ELSE book_id END WHERE book_id=?",
      )
      .bind(n + 10, items[33]!.item_id, other, book_id)
      .run();
    const expected = items.filter((_, i) => i !== 33);
    for (const i of [1, 3]) {
      const row = items[i]!;
      const progressList = async () => ({
        list: [{ book_id, ...row, read_timestamp_ms: baseNow + i }],
        trace: [],
      });
      const progress = await handleGetProgress(
        { view: "all", force_refresh: true },
        makeCtx({ db: base, usr: { progressList } }),
      );
      const chapter_order = row.real_chapter_order ?? row.chapter_index;
      expect(progress, why(i, "progress", chapter_order)).toMatchObject({
        items: [{ item_id: row.item_id, chapter_order }],
      });
    }
    for (const label of ["toc", "summaries", "summaries-warm"] as const) {
      const warm = label === "summaries-warm";
      const mode = label === "toc" ? "toc" : "summaries";
      const start = m.cost.read,
        writes = m.cost.written;
      summaries.mockClear();
      let peak = 0;
      for (
        let offset = mode === "toc" ? 0 : 1;
        offset < expected.length;
        offset += 50
      ) {
        const before = m.cost.read;
        const page = await handleGetDirectory(
          mode === "toc"
            ? { mode, book_id, offset, limit: 50 }
            : {
                mode,
                book_id,
                after_item_id: expected[offset - 1]!.item_id,
                limit: 50,
              },
          ctx,
        );
        const slice = expected.slice(offset, offset + 50);
        const msg = why(offset, label, 5 * n + 199);
        expect(
          page.chapters.map((x) => [x.item_id, "order" in x && x.order]),
          msg,
        ).toEqual(slice.map((x) => [x.item_id, x.stored]));
        const more = offset + 50 < expected.length;
        expect(page.has_more, msg).toBe(more);
        if (mode === "toc")
          expect(page.next_offset, msg).toBe(more ? offset + 50 : null);
        else {
          expect(page, msg).toMatchObject({
            next_after_item_id: more ? slice.at(-1)!.item_id : null,
          });
          expect(
            page.chapters.map((c) => "summary" in c && c.summary),
            msg,
          ).toEqual(slice.map((x) => mixed + x.item_id));
        }
        const read = m.cost.read - before;
        within(read, 5 * n + 199, msg);
        peak = Math.max(peak, read);
      }
      if (warm)
        expect(summaries.mock.calls.flatMap(([, ids]) => ids)).toEqual(
          expected
            .slice(1)
            .filter((x) => x.version.startsWith("fallback-"))
            .map((x) => x.item_id),
        );
      if (mode === "toc") expect(m.cost.written).toBe(writes);
      else
        within(
          m.cost.written - writes,
          warm ? n / 100 : n,
          why(0, label + " writes", warm ? n / 100 : n),
        );
      const total = m.cost.read - start,
        pages = n / 50;
      console.info(label, n, peak, total, m.cost.written - writes);
      slope(label + " peak", peak, 5 * n + 199);
      const journeyLimit =
        pages * (mode === "toc" ? 5 * n + 10 : 2.6 * n + 100);
      within(
        total,
        journeyLimit,
        why(pages, label + " cumulative", journeyLimit),
      );
      slope(label + " per page", total / pages, journeyLimit / pages);
    }
    expect(directory).not.toHaveBeenCalled();
    await m.explain();
  }
}, 30000);
