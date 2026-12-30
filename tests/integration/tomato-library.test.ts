import { migrate } from "../migrations";
import { it, expect, beforeAll, afterAll, vi } from "vitest";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { compatibility } from "./harness";
import { libraryStore } from "../../gateway/policy/library";
import type { Env } from "../../gateway/env";
import {
  saveChapterBody,
  syncDirectoryRows,
  upsertBooks,
  readStoredChapter,
} from "../../servers/tomato-novel/storage/library-store";
import { parseChapterHtml } from "../../servers/tomato-novel/protocol/device";
import { searchLibraryIndex } from "../../servers/tomato-novel/search/query";
import {
  tokenizeForIndex,
  buildFtsQuery,
} from "../../servers/tomato-novel/search/bigram";
import {
  judgeFreshness,
  bookWindowSec,
} from "../../servers/tomato-novel/freshness/matrix";
import {
  handleSearchBooks,
  handleDiscoverCatalog,
} from "../../servers/tomato-novel/tools/public/search-catalog";
import { handleListShelf } from "../../servers/tomato-novel/tools/user/shelf";
import { handlePutMark } from "../../servers/tomato-novel/tools/local-handlers";
import {
  runArchiveSlice,
  nextBackoffMs,
  advanceContiguousCursor,
  BATCH_FULL_MAX_CHAPTERS,
  MIN_IP_BACKOFF_MS,
} from "../../servers/tomato-novel/archive/runner";
import {
  exportWeeklySnapshot,
  restoreWeeklySnapshot,
  isoWeekKey,
  isWeeklyBackupDue,
} from "../../servers/tomato-novel/archive/backup";
import { TomatoError } from "../../servers/tomato-novel/errors";
import type {
  LibraryBlobStore,
  TomatoToolContext,
} from "../../servers/tomato-novel/ports";

const it30 = (name: string, fn: () => Promise<unknown>, timeout = 60_000) =>
  it(name, fn, timeout);

let mf: Miniflare;
let tdb: D1Database;
let mainDb: D1Database, otherDb: D1Database;
async function sentinels() {
  return Promise.all(
    [mainDb, otherDb].map((db) =>
      db
        .prepare("SELECT * FROM isolation_probe ORDER BY owner")
        .all()
        .then((r) => r.results),
    ),
  );
}
let baseline: Awaited<ReturnType<typeof sentinels>>;
let store: LibraryBlobStore;

const NOW0 = Date.UTC(2026, 11, 28, 12, 0, 0); // Monday after 03:00 UTC
const B1 = "7422707296066604094";

beforeAll(async () => {
  mf = new Miniflare(
    convertV4MiniflareOptions({
      ...compatibility,
      modules: [
        {
          type: "ESModule",
          path: "noop.mjs",
          contents:
            "export default { async fetch() { return new Response('ok'); } }",
        },
      ],
      d1Databases: ["DB", "TOMATO_DB", "OTHER_DB"],
      r2Buckets: ["LIBRARY"],
    }),
  );
  mainDb = (await mf.getD1Database("DB")) as unknown as D1Database;
  await migrate(mainDb, "DB");
  otherDb = (await mf.getD1Database("OTHER_DB")) as unknown as D1Database;
  for (const [db, owner] of [
    [mainDb, "gateway"],
    [otherDb, "other-service"],
  ] as const) {
    await db.exec(
      "CREATE TABLE isolation_probe(owner TEXT PRIMARY KEY, value INTEGER)",
    );
    await db
      .prepare("INSERT INTO isolation_probe VALUES(?,41)")
      .bind(owner)
      .run();
  }
  baseline = await sentinels();
  tdb = (await mf.getD1Database("TOMATO_DB")) as unknown as D1Database;
  await migrate(tdb, "TOMATO_DB");
  const r2 = await mf.getR2Bucket("LIBRARY");
  const mem = new Map<string, Uint8Array>();
  store = {
    async put(key, body, opts) {
      if (opts?.onlyIfAbsent !== false && mem.has(key)) return false;
      mem.set(key, new Uint8Array(body));
      return true;
    },
    async get(key) {
      const b = mem.get(key);
      return b ? { key, bytes: b } : null;
    },
    async delete(keys) {
      for (const k of Array.isArray(keys) ? keys : [keys]) mem.delete(k);
    },
    async list(prefix, _cursor, limit = 1000) {
      return {
        keys: [...mem.keys()]
          .filter((k) => k.startsWith(prefix))
          .slice(0, limit),
        truncated: false,
      };
    },
  };
  void r2;
}, 60_000);

afterAll(async () => {
  await mf?.dispose();
});

function makeParsed(lines: { idx: number; text: string }[]) {
  const html = lines.map((l) => `<p idx="${l.idx}">${l.text}</p>`).join("");
  const p = parseChapterHtml(html);
  expect(p.valid).toBe(true);
  return p;
}

it30(
  "uses Contentless C2-Bigram FTS5 with two-char names, R2 exact snippets and opt-in switch",
  async () => {
    const items = [0, 1, 2, 3].map((i) => ({
      item_id: String(8000000000000000010n + BigInt(i)),
      title: `第${i + 1}章 山门`,
      order: i,
      volume_name: "正文卷",
      version: "v1",
    }));
    const first = await syncDirectoryRows(tdb, B1, items, "toc1", NOW0);
    expect(first.changed).toBe(4);
    const again = await syncDirectoryRows(tdb, B1, items, "toc1", NOW0 + 10);
    expect(again.changed).toBe(0); // hash diff prevents write amplification

    // Switch off by default: body stored in R2 but NOT added to body FTS.
    const offRes = await saveChapterBody(tdb, store, {
      bookId: B1,
      itemId: items[3]!.item_id,
      title: items[3]!.title,
      upstreamVersion: "v1",
      sourceRoute: "104",
      parsed: makeParsed([{ idx: 0, text: "苏白独自走进雨巷深处慢慢前行。" }]),
      now: NOW0 + 100,
    });
    expect(offRes.indexed).toBe(false);

    await tdb
      .prepare("UPDATE tomato_books SET fulltext_indexed = 1 WHERE book_id = ?")
      .bind(B1)
      .run();
    const s1 = await saveChapterBody(tdb, store, {
      bookId: B1,
      itemId: items[0]!.item_id,
      title: items[0]!.title,
      upstreamVersion: "v1",
      sourceRoute: "104",
      parsed: makeParsed([
        { idx: 0, text: "萧炎在天焚炼气塔外修炼斗技，周围人声鼎沸。" },
        { idx: 5, text: "宁姚站在剑气长城的城头看着远处飘雪。" },
      ]),
      now: NOW0 + 200,
    });
    expect(s1.indexed).toBe(true);

    await saveChapterBody(tdb, store, {
      bookId: B1,
      itemId: items[1]!.item_id,
      title: items[1]!.title,
      upstreamVersion: "v1",
      sourceRoute: "104",
      parsed: makeParsed([
        {
          idx: 0,
          text: "宁儿在小镇玩耍，姚远在三千里外的书院读书，二人素未谋面。",
        },
      ]),
      now: NOW0 + 300,
    });

    // Contentless table does not return stored column text.
    const rawCol = await tdb
      .prepare("SELECT body_bi FROM tomato_chapter_body_fts LIMIT 1")
      .first<{ body_bi: string | null }>();
    expect(rawCol?.body_bi ?? null).toBeNull();

    const r = await searchLibraryIndex({
      db: tdb,
      library: store,
      query: "宁姚",
      scope: "bodies",
      offset: 0,
      limit: 10,
      now: NOW0 + 1000,
    });
    expect(r.items.length).toBe(1);
    expect(r.items[0]).toMatchObject({
      hit_type: "body",
      item_id: items[0]!.item_id,
      para_index: 5,
    });
    expect(r.items[0]!.snippet).toContain("宁姚");
    expect(r.items[0]!.snippet).not.toContain("<p");

    // Metadata / title / mark scope + tokenization unit invariants.
    expect(tokenizeForIndex("我，你")).not.toContain("我你");
    expect(tokenizeForIndex("𠀀𠀀")).toContain("𠀀𠀀");
    expect(tokenizeForIndex("Python修炼")).toBe("python 修炼");
    expect(buildFtsQuery("剑", { allowSingleHan: true }).match).toContain(
      '"剑"*',
    );
    expect(buildFtsQuery("！！！", { allowSingleHan: true }).match).toBeNull();

    // FTS 4GB soft budget pauses new FTS writes but still persists R2 body.
    await tdb
      .prepare(
        "UPDATE tomato_app_state SET chapter_body_fts_bytes = ? WHERE id = 1",
      )
      .bind(3_999_999_999)
      .run();
    const budgetRes = await saveChapterBody(tdb, store, {
      bookId: B1,
      itemId: items[2]!.item_id,
      title: items[2]!.title,
      upstreamVersion: "v1",
      sourceRoute: "104",
      forceIndex: true,
      parsed: makeParsed([{ idx: 0, text: "陆沉在河畔观棋悟道半日不语。" }]),
      now: NOW0 + 400,
    });
    expect(budgetRes.budgetLimited).toBe(true);
    expect(budgetRes.indexed).toBe(false);
    const storedBody = await readStoredChapter(store, budgetRes.r2Key);
    expect(storedBody?.paragraphs[0]!.text).toContain("陆沉");
    await tdb
      .prepare(
        "UPDATE tomato_app_state SET chapter_body_fts_bytes = 0 WHERE id = 1",
      )
      .run();
  },
);

it30("preserves immutable multi-version chapter bodies in R2", async () => {
  const bid = "7422707296066604001";
  const item = "8000000000000001001";
  const p1 = makeParsed([
    { idx: 0, text: "初版正文第一段内容，作者尚未修改文字。" },
  ]);
  const a = await saveChapterBody(tdb, store, {
    bookId: bid,
    itemId: item,
    title: "初版标题",
    upstreamVersion: "v1",
    sourceRoute: "104",
    parsed: p1,
    now: NOW0 + 1000,
  });
  const p2 = makeParsed([
    { idx: 0, text: "作者修文后的第二版正文，词句已经改写。" },
  ]);
  const b = await saveChapterBody(tdb, store, {
    bookId: bid,
    itemId: item,
    title: "初版标题",
    upstreamVersion: "v2",
    sourceRoute: "104",
    parsed: p2,
    now: NOW0 + 2000,
  });
  expect(a.r2Key).not.toBe(b.r2Key);
  const oldObj = await readStoredChapter(store, a.r2Key);
  const newObj = await readStoredChapter(store, b.r2Key);
  expect(oldObj?.paragraphs[0]!.text).toContain("初版正文");
  expect(newObj?.paragraphs[0]!.text).toContain("第二版正文");
  expect(newObj?.upstream_version).toBe("v2");

  // Identical content + timestamp does not create duplicate version rows.
  await saveChapterBody(tdb, store, {
    bookId: bid,
    itemId: item,
    title: "初版标题",
    upstreamVersion: "v2",
    sourceRoute: "104",
    parsed: p2,
    now: NOW0 + 2000,
  });
  const versions = await tdb
    .prepare(
      "SELECT COUNT(*) AS n FROM tomato_chapter_versions WHERE item_id = ?",
    )
    .bind(item)
    .first<{ n: number }>();
  expect(versions?.n).toBe(2);
});

it30(
  "honors F0-F5 freshness windows, empty-packet preservation and user snapshot lane isolation",
  async () => {
    expect(
      judgeFreshness({ fetchedAtMs: 0, windowSec: 300, nowMs: 299_000 }).fresh,
    ).toBe(true);
    expect(
      judgeFreshness({ fetchedAtMs: 0, windowSec: 300, nowMs: 301_000 }).fresh,
    ).toBe(false);
    expect(bookWindowSec("completed")).toBe(604_800);
    expect(bookWindowSec("ongoing")).toBe(3600);

    const book = {
      book_id: "7422707296066605001",
      title: "第一版书名",
      author: "甲",
      cover_url: "",
      abstract: "简介",
      category: "仙侠",
    };
    let nowMs = NOW0 + 10_000;
    const searchMock: any = vi.fn(async () => ({
      json: {
        code: 0,
        search_tabs: [
          {
            data: [
              {
                book_data: {
                  book_id: book.book_id,
                  book_name: book.title,
                  author: "甲",
                  abstract: "简介",
                },
              },
            ],
          },
        ],
      },
      trace: ["API-070:0"],
    }));
    const ctx: TomatoToolContext = {
      db: tdb,
      library: store,
      api: { pub: { search: searchMock } as any, usr: {} as any },
      signal: AbortSignal.timeout(10_000),
      now: () => nowMs,
      wakeArchive: async () => {},
    };

    const first: any = await handleSearchBooks(
      {
        mode: "search",
        query: "剑来",
        tab: "book",
        offset: 0,
        limit: 10,
        force_refresh: false,
      },
      ctx,
    );
    expect(first.source).toBe("upstream");
    expect(first.returned).toBe(1);
    const storedRow = await tdb
      .prepare(
        "SELECT fetched_at FROM tomato_snapshots WHERE api_id = 'API-070'",
      )
      .first<{ fetched_at: number }>();
    const firstFetchedAt = storedRow!.fetched_at;

    nowMs += 60_000; // fresh within 300s
    const hit: any = await handleSearchBooks(
      {
        mode: "search",
        query: "剑来",
        tab: "book",
        offset: 0,
        limit: 10,
        force_refresh: false,
      },
      ctx,
    );
    expect(hit.freshness.cached).toBe(true);
    expect(searchMock).toHaveBeenCalledTimes(1);

    nowMs += 400_000; // stale; empty packet must not overwrite
    searchMock.mockImplementationOnce(async () => ({
      json: { code: 0, search_tabs: [] },
      trace: ["API-070:0"],
    }));
    const fallbackEmpty: any = await handleSearchBooks(
      {
        mode: "search",
        query: "剑来",
        tab: "book",
        offset: 0,
        limit: 10,
        force_refresh: true,
      },
      ctx,
    );
    expect(fallbackEmpty.stale).toBe(true);
    expect(fallbackEmpty.degraded).toBe(true);
    expect(fallbackEmpty.books[0].title).toBe("第一版书名");
    expect(fallbackEmpty.freshness.fetched_at).toBe(
      new Date(firstFetchedAt).toISOString(),
    );

    searchMock.mockRejectedValueOnce(
      new TomatoError("RATE_LIMITED", "rate", { retryable: true }),
    );
    const fallbackRate: any = await handleSearchBooks(
      {
        mode: "search",
        query: "剑来",
        tab: "book",
        offset: 0,
        limit: 10,
        force_refresh: true,
      },
      ctx,
    );
    expect(fallbackRate.stale).toBe(true);
    expect(fallbackRate.message).toContain("rate limited");
    const afterRows = await tdb
      .prepare(
        "SELECT fetched_at FROM tomato_snapshots WHERE api_id = 'API-070' AND cache_key = (SELECT cache_key FROM tomato_snapshots WHERE api_id='API-070' LIMIT 1)",
      )
      .first<{ fetched_at: number }>();
    void afterRows;
    const check = await tdb
      .prepare(
        "SELECT payload_json, fetched_at FROM tomato_snapshots WHERE api_id = 'API-070'",
      )
      .all<{ payload_json: string; fetched_at: number }>();
    expect(
      check.results.some(
        (r) =>
          JSON.parse(r.payload_json).books?.[0]?.title === "第一版书名" &&
          r.fetched_at === firstFetchedAt,
      ),
    ).toBe(true);

    // Personalized mall (API-082) snapshots forced lane='user' and account-scoped.
    await tdb
      .prepare(
        "UPDATE tomato_app_state SET account_id = 'user-one' WHERE id = 1",
      )
      .run();
    const mallMock: any = vi.fn(async () => ({
      json: {
        code: 0,
        data: {
          tab_item: [
            { title: "推荐", cell_data: [{ cell_id_str: "c1", title: "榜" }] },
          ],
        },
      },
      trace: ["API-082:0"],
      lane: "user",
    }));
    const mallCtx: TomatoToolContext = {
      ...ctx,
      api: { pub: { discover: mallMock } as any, usr: {} as any },
    };
    // Force bookCards non-empty by returning card-like node so meaningful passes.
    mallMock.mockImplementation(async () => ({
      json: {
        code: 0,
        data: {
          tab_item: [
            {
              title: "推荐",
              cell_data: [
                {
                  book_id: "7422707296066605999",
                  book_name: "个性书",
                  author: "乙",
                },
              ],
            },
          ],
        },
      },
      trace: ["API-082:0"],
      lane: "user",
    }));
    await handleDiscoverCatalog(
      {
        mode: "mall",
        personalized: true,
        gender: "male",
        tab_type: 2,
        offset: 0,
        limit: 10,
        force_refresh: false,
      },
      mallCtx,
    );
    await tdb
      .prepare(
        "UPDATE tomato_app_state SET account_id = 'user-two' WHERE id = 1",
      )
      .run();
    await handleDiscoverCatalog(
      {
        mode: "mall",
        personalized: true,
        gender: "male",
        tab_type: 2,
        offset: 0,
        limit: 10,
        force_refresh: false,
      },
      mallCtx,
    );
    const mallRows = await tdb
      .prepare(
        "SELECT lane, account_scope FROM tomato_snapshots WHERE api_id = 'API-082'",
      )
      .all<{ lane: string; account_scope: string }>();
    expect(mallRows.results.length).toBe(2);
    expect(
      mallRows.results.every(
        (r) => r.lane === "user" && r.account_scope.length > 0,
      ),
    ).toBe(true);
    expect(new Set(mallRows.results.map((r) => r.account_scope)).size).toBe(2);

    // F5 expired session never serves fake online shelf; network failure falls back to mirror.
    const shelfBook = "7422707296066605002";
    await tdb
      .prepare(
        "INSERT OR IGNORE INTO tomato_books (book_id, title, created_at, updated_at) VALUES (?, '镜像书', ?, ?)",
      )
      .bind(shelfBook, nowMs, nowMs)
      .run();
    await tdb
      .prepare(
        "INSERT INTO tomato_shelf (book_id, in_shelf, synced_at) VALUES (?, 1, ?)",
      )
      .bind(shelfBook, nowMs)
      .run();
    await tdb
      .prepare("UPDATE tomato_app_state SET shelf_fetched_at = ? WHERE id = 1")
      .bind(nowMs - 10 * 60_000)
      .run();
    const shelfCtx = (err: Error): TomatoToolContext => ({
      ...ctx,
      api: {
        pub: {} as any,
        usr: {
          shelfList: vi.fn(async () => {
            throw err;
          }),
        } as any,
      },
    });
    await expect(
      handleListShelf(
        {
          view: "shelf",
          group_name: undefined,
          enrich: false,
          offset: 0,
          limit: 10,
          force_refresh: true,
        },
        shelfCtx(new TomatoError("TOOL_NOT_ALLOWED", "reconnect")),
      ),
    ).rejects.toMatchObject({ code: "TOOL_NOT_ALLOWED" });
    const mirror = await handleListShelf(
      {
        view: "shelf",
        group_name: undefined,
        enrich: false,
        offset: 0,
        limit: 10,
        force_refresh: true,
      },
      shelfCtx(new TomatoError("TIMEOUT", "t")),
    );
    expect(mirror.stale).toBe(true);
    expect(mirror.items.some((x: any) => x.book_id === shelfBook)).toBe(true);
  },
);

it30(
  "runs bounded 30-chapter slices with contiguous verified cursor and >=30s IP backoff",
  async () => {
    const bid = "7422707296066606001";
    const items = Array.from({ length: 130 }, (_, i) => ({
      item_id: String(8100000000000000000n + BigInt(i)),
      title: `第${i + 1}章`,
      order: i,
      volume_name: "",
      version: "v1",
    }));
    await upsertBooks(
      tdb,
      [
        {
          book_id: bid,
          title: "归档书",
          author: "甲",
          cover_url: "",
          abstract: "",
          category: "",
        },
      ],
      NOW0,
    );
    await syncDirectoryRows(tdb, bid, items, "toc", NOW0);
    await tdb
      .prepare(
        "INSERT INTO tomato_archive_jobs (book_id, status, start_order, cursor_order, batch_size, batches_per_slice, pacing_ms, next_run_at, created_at, updated_at) VALUES (?, 'queued', 0, 0, 30, 4, 1350, 0, ?, ?)",
      )
      .bind(bid, NOW0, NOW0)
      .run();

    expect(BATCH_FULL_MAX_CHAPTERS).toBe(30);
    expect(MIN_IP_BACKOFF_MS).toBe(30_000);
    expect(nextBackoffMs(0)).toBeGreaterThanOrEqual(30_000);
    expect(nextBackoffMs(10)).toBeLessThanOrEqual(15 * 60_000);

    let fakeNow = NOW0 + 10_000;
    let lastStart = 0;
    const batchSizes: number[] = [];
    const intervals: number[] = [];
    const sleep = vi.fn(async (ms: number) => {
      fakeNow += ms;
    });
    const upstream = {
      directory: vi.fn(async () => ({ items, tocMd5: "toc" })),
      fetchBatch155: vi.fn(async (_bookId: string, ids: string[]) => {
        batchSizes.push(ids.length);
        if (lastStart) intervals.push(fakeNow - lastStart);
        lastStart = fakeNow;
        const out: Record<string, any> = {};
        for (const id of ids)
          out[id] = {
            clean: true,
            text: `<p idx="0">第${id.slice(-3)}章正文内容宁姚修炼故事，字数充足用于测试归档入库与检索。</p>`,
            puaCount: 0,
            title: "t",
          };
        return {
          topCode: 0,
          httpStatus: 200,
          cleanCount: ids.length,
          items: out,
        };
      }),
    };
    const deps = {
      db: tdb,
      library: store,
      upstream,
      sleep,
      clock: () => fakeNow,
    };

    const s1 = await runArchiveSlice(deps, { bookId: bid });
    expect(s1.ranBatches).toBe(4);
    expect(batchSizes.slice(0, 4).every((n) => n === 30)).toBe(true);
    expect(intervals.slice(0, 3).every((ms) => ms >= 1350)).toBe(true);
    expect(s1.jobStatus).not.toBe("completed");
    const midJob = await tdb
      .prepare("SELECT cursor_order FROM tomato_archive_jobs WHERE book_id = ?")
      .bind(bid)
      .first<{ cursor_order: number }>();
    expect(midJob!.cursor_order).toBe(120);

    const s2 = await runArchiveSlice(deps, { bookId: bid });
    expect(s2.jobStatus).toBe("completed");
    // Batch requests never exceeded 30 across all slices.
    expect(batchSizes.every((n) => n <= 30)).toBe(true);

    // Contiguous cursor stops at first unverified item_id while saving later verified chapters.
    const cBid = "7422707296066606002";
    const cItems = Array.from({ length: 10 }, (_, i) => ({
      item_id: String(8200000000000000000n + BigInt(i)),
      title: `第${i + 1}章`,
      order: i,
      volume_name: "",
      version: "v1",
    }));
    await syncDirectoryRows(tdb, cBid, cItems, "", NOW0);
    await tdb
      .prepare(
        "INSERT INTO tomato_archive_jobs (book_id, status, start_order, cursor_order, batch_size, batches_per_slice, pacing_ms, next_run_at, created_at, updated_at) VALUES (?, 'queued', 0, 0, 30, 4, 1350, 0, ?, ?)",
      )
      .bind(cBid, NOW0, NOW0)
      .run();
    let missingIdx: number | null = 1;
    const cCalls: string[][] = [];
    const cUpstream = {
      directory: vi.fn(async () => ({ items: cItems, tocMd5: "" })),
      fetchBatch155: vi.fn(async (_b: string, ids: string[]) => {
        cCalls.push([...ids]);
        const out: Record<string, any> = {};
        for (const id of ids) {
          if (missingIdx !== null && id === cItems[missingIdx]!.item_id)
            continue;
          out[id] = {
            clean: true,
            text: `<p idx="0">章节正文完整段落用于游标连续性校验测试，内容足够长。</p>`,
            puaCount: 0,
            title: "t",
          };
        }
        return {
          topCode: 0,
          httpStatus: 200,
          cleanCount: Object.keys(out).length,
          items: out,
        };
      }),
    };
    let curClock = NOW0 + 500_000;
    const cDeps = {
      db: tdb,
      library: store,
      upstream: cUpstream,
      sleep: async () => {},
      clock: () => curClock,
    };
    await runArchiveSlice(cDeps, { bookId: cBid });
    const jAfterFirst = await tdb
      .prepare(
        "SELECT cursor_order, contiguous_item_id FROM tomato_archive_jobs WHERE book_id = ?",
      )
      .bind(cBid)
      .first<{ cursor_order: number; contiguous_item_id: string }>();
    expect(jAfterFirst!.cursor_order).toBe(1);
    expect(jAfterFirst!.contiguous_item_id).toBe(cItems[0]!.item_id);
    // Later verified chapters (2..9) were persisted even though cursor stopped at 1.
    const savedLater = await tdb
      .prepare(
        "SELECT COUNT(*) AS n FROM tomato_chapters WHERE book_id = ? AND chapter_order >= 2 AND active_r2_key IS NOT NULL",
      )
      .bind(cBid)
      .first<{ n: number }>();
    expect(savedLater?.n).toBe(8);

    // Next slice only re-fetches chapter 1, never re-downloads verified 2..9.
    missingIdx = null;
    curClock += 120_000;
    const callsBeforeSecond = cCalls.length;
    await runArchiveSlice(cDeps, { bookId: cBid });
    expect(cCalls[callsBeforeSecond]).toEqual([cItems[1]!.item_id]);
    const jAfterSecond = await tdb
      .prepare(
        "SELECT status, cursor_order FROM tomato_archive_jobs WHERE book_id = ?",
      )
      .bind(cBid)
      .first<{ status: string; cursor_order: number }>();
    expect(jAfterSecond!.status).toBe("completed");

    // topCode 101003 -> immediate >=30s backoff, zero retries while cooling down.
    const rBid = "7422707296066606003";
    const rItems = Array.from({ length: 30 }, (_, i) => ({
      item_id: String(8300000000000000000n + BigInt(i)),
      title: `第${i + 1}章`,
      order: i,
      volume_name: "",
      version: "v1",
    }));
    await syncDirectoryRows(tdb, rBid, rItems, "", NOW0);
    await tdb
      .prepare(
        "INSERT INTO tomato_archive_jobs (book_id, status, start_order, cursor_order, batch_size, batches_per_slice, pacing_ms, next_run_at, created_at, updated_at) VALUES (?, 'queued', 0, 0, 30, 6, 1350, 0, ?, ?)",
      )
      .bind(rBid, NOW0, NOW0)
      .run();
    let clockRisk = NOW0 + 1_000_000;
    const riskFetch = vi.fn(async () => ({
      topCode: 101003,
      httpStatus: 200,
      cleanCount: 0,
      items: {},
    }));
    const rDeps = {
      db: tdb,
      library: store,
      upstream: {
        directory: vi.fn(async () => ({ items: rItems, tocMd5: "" })),
        fetchBatch155: riskFetch,
      },
      sleep: async () => {},
      clock: () => clockRisk,
    };
    const r1 = await runArchiveSlice(rDeps, { bookId: rBid });
    expect(riskFetch).toHaveBeenCalledTimes(1);
    expect(r1.backoffUntil).not.toBeNull();
    expect(r1.backoffUntil! - clockRisk).toBeGreaterThanOrEqual(30_000);
    const r2 = await runArchiveSlice(rDeps, { bookId: rBid });
    expect(r2.ranBatches).toBe(0);
    expect(riskFetch).toHaveBeenCalledTimes(1); // never hammered at 0ms/500ms

    // Consecutive 2 degraded batches (1 chapter returned of 30) -> >=30s backoff and slice stops.
    const dBid = "7422707296066606004";
    const dItems = Array.from({ length: 60 }, (_, i) => ({
      item_id: String(8400000000000000000n + BigInt(i)),
      title: `第${i + 1}章`,
      order: i,
      volume_name: "",
      version: "v1",
    }));
    await syncDirectoryRows(tdb, dBid, dItems, "", NOW0);
    await tdb
      .prepare(
        "INSERT INTO tomato_archive_jobs (book_id, status, start_order, cursor_order, batch_size, batches_per_slice, pacing_ms, next_run_at, created_at, updated_at) VALUES (?, 'queued', 0, 0, 30, 6, 1350, 0, ?, ?)",
      )
      .bind(dBid, NOW0, NOW0)
      .run();
    const degFetch = vi.fn(async (_b: string, ids: string[]) => ({
      topCode: 0,
      httpStatus: 200,
      cleanCount: 1,
      items: {
        [ids[0]!]: {
          clean: true,
          text: `<p idx="0">降级批仅返回首章正文但内容依旧足够长度供测试使用。</p>`,
          puaCount: 0,
          title: "t",
        },
      },
    }));
    const dDeps = {
      db: tdb,
      library: store,
      upstream: {
        directory: vi.fn(async () => ({ items: dItems, tocMd5: "" })),
        fetchBatch155: degFetch,
      },
      sleep: async () => {},
      clock: () => clockRisk + 100_000,
    };
    const d1 = await runArchiveSlice(dDeps, { bookId: dBid });
    expect(degFetch).toHaveBeenCalledTimes(2); // stops right after 2 consecutive degraded batches
    expect(d1.backoffUntil).not.toBeNull();
    expect(d1.backoffUntil! - (clockRisk + 100_000)).toBeGreaterThanOrEqual(
      30_000,
    );

    // Pure contiguous helper check.
    const adv = advanceContiguousCursor(
      [
        { chapter_order: 0, item_id: "a" },
        { chapter_order: 1, item_id: "b" },
        { chapter_order: 2, item_id: "c" },
      ],
      new Set(["a", "c"]),
      0,
    );
    expect(adv).toEqual({ cursorOrder: 1, lastItemId: "a" });
  },
);

it30(
  "exports compressed weekly JSONL snapshots to R2, retains 8 weeks and restores cleanly",
  async () => {
    // Seed personal and snapshot rows so all 9 tables have content.
    const bid = "7422707296066607001";
    await upsertBooks(
      tdb,
      [
        {
          book_id: bid,
          title: "冷备书",
          author: "作者",
          cover_url: "",
          abstract: "摘要",
          category: "奇幻",
        },
      ],
      NOW0,
    );
    await tdb
      .prepare(
        "INSERT OR IGNORE INTO tomato_shelf (book_id, in_shelf, synced_at) VALUES (?, 1, ?)",
      )
      .bind(bid, NOW0)
      .run();
    await tdb
      .prepare(
        "INSERT OR IGNORE INTO tomato_progress (book_id, item_id, paragraph_id, read_timestamp_ms, source, synced_at) VALUES (?, '888', '4', ?, 'local_write', ?)",
      )
      .bind(bid, NOW0, NOW0)
      .run();
    await tdb
      .prepare(
        "INSERT OR IGNORE INTO tomato_read_chapters (book_id, item_id, first_seen_at) VALUES (?, '888', ?)",
      )
      .bind(bid, NOW0)
      .run();
    await tdb
      .prepare(
        "INSERT OR IGNORE INTO tomato_snapshots (cache_key, lane, api_id, tier, payload_json, fetched_at) VALUES ('bk:1', 'public', 'API-088', 'F1', '{}', ?)",
      )
      .bind(NOW0)
      .run();

    const markCtx: TomatoToolContext = {
      db: tdb,
      library: store,
      api: { pub: {} as any, usr: {} as any },
      signal: AbortSignal.timeout(5000),
      now: () => NOW0,
      wakeArchive: async () => {},
    };
    await handlePutMark(
      {
        action: "upsert",
        kind: "note",
        book_id: bid,
        item_id: "888",
        para_index: 4,
        note_text: "冷备测试笔记",
        tags: ["冷备"],
      },
      markCtx,
    );

    const exp = await exportWeeklySnapshot(tdb, store, NOW0);
    expect(isoWeekKey(NOW0)).toBe(exp.week);
    expect(isWeeklyBackupDue(NOW0, exp.week)).toBe(false);
    expect(isWeeklyBackupDue(NOW0 + 7 * 86400_000, exp.week)).toBe(true);

    // Inject 10 dummy older week folders to test retention of newest 8.
    for (let i = 1; i <= 10; i++) {
      const wk = `2025-W${String(i).padStart(2, "0")}`;
      await store.put(
        `tomato/snapshots/${wk}/tomato_books.jsonl.gz`,
        new TextEncoder().encode("x"),
        { onlyIfAbsent: false },
      );
    }
    await exportWeeklySnapshot(tdb, store, NOW0);
    let cursor: string | undefined;
    const keys: string[] = [];
    do {
      const page = await store.list("tomato/snapshots/", cursor, 1000);
      keys.push(...page.keys);
      cursor = page.cursor;
    } while (cursor);
    const weeks = [...new Set(keys.map((k) => k.split("/")[2]!))].sort();
    expect(weeks.length).toBe(8);
    expect(weeks).not.toContain("2025-W01");
    expect(weeks).toContain(exp.week);
    expect(keys).toContain(`tomato/snapshots/${exp.week}/manifest.json`);

    const tables = [
      "tomato_books",
      "tomato_chapters",
      "tomato_chapter_versions",
      "tomato_shelf",
      "tomato_progress",
      "tomato_read_chapters",
      "tomato_marks",
      "tomato_snapshots",
      "tomato_archive_jobs",
    ] as const;
    const before: Record<string, number> = {};
    for (const t of tables)
      before[t] = (await tdb
        .prepare(`SELECT COUNT(*) AS n FROM ${t}`)
        .first<{ n: number }>())!.n;

    // Wipe D1 business tables in reverse FK order.
    for (const t of [...tables].reverse())
      await tdb.prepare(`DELETE FROM ${t}`).run();
    const afterWipe = await tdb
      .prepare("SELECT COUNT(*) AS n FROM tomato_books")
      .first<{ n: number }>();
    expect(afterWipe?.n).toBe(0);

    const restored = await restoreWeeklySnapshot(tdb, store, exp.week);
    for (const t of tables) {
      const nowCount = (await tdb
        .prepare(`SELECT COUNT(*) AS n FROM ${t}`)
        .first<{ n: number }>())!.n;
      expect(nowCount, t).toBe(before[t]);
      expect(restored.restored[t]).toBe(exp.tables[t]);
    }
    const restoredMark = await tdb
      .prepare(
        "SELECT note_text FROM tomato_marks WHERE origin = 'local' AND book_id = ?",
      )
      .bind(bid)
      .first<{ note_text: string }>();
    expect(restoredMark?.note_text).toBe("冷备测试笔记");
  },
  60_000,
);

it30(
  "stores zero credentials in TOMATO_DB schema and leaves main DB untouched",
  async () => {
    await syncDirectoryRows(tdb, "7422707296066604095", [], "isolation", NOW0);
    expect(await sentinels()).toEqual(baseline);
    expect(baseline).toEqual([
      [{ owner: "gateway", value: 41 }],
      [{ owner: "other-service", value: 41 }],
    ]);
    const schema = await tdb
      .prepare("SELECT name, sql FROM sqlite_master WHERE sql IS NOT NULL")
      .all<{ name: string; sql: string }>();
    for (const row of schema.results) {
      expect(row.sql.toLowerCase()).not.toMatch(
        /cookie|credentials_enc|password|jar_cipher|sessionid=/,
      );
    }
    expect(schema.results.some((r) => r.name === "tomato_snapshots")).toBe(
      true,
    );
    expect(
      schema.results.some((r) => r.name === "tomato_chapter_body_fts"),
    ).toBe(true);
  },
);
