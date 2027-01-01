import { tools as tomatoTools } from "../../servers/tomato-novel/tools";
import { parseTopics, parseHighlights, parseParaCounts, rawCommunityListLength } from "../../servers/tomato-novel/tools/parsers";
import { meter } from "../support/d1";
import {
  bytes,
  mixed,
  evidence,
  within,
} from "../support/scale";
import { migrate } from "../migrations";
import { readFileSync } from "node:fs";
import { run as runCode } from "../../gateway/codemode";
vi.mock("../../gateway/codemode/wasm", () => ({
  default: Reflect.construct(WebAssembly.Module, [
    readFileSync(
      "node_modules/@jitl/quickjs-wasmfile-release-sync/dist/emscripten-module.wasm",
    ),
  ]),
}));
import { it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { compatibility } from "./harness";
import {
  saveChapterBody,
  syncDirectoryRows,
  upsertBooks,
  readStoredChapter,
} from "../../servers/tomato-novel/storage/library-store";
import { parseChapterHtml } from "../../servers/tomato-novel/protocol/device";
import { searchLibraryIndex } from "../../servers/tomato-novel/search/query";
import { buildFtsQuery } from "../../servers/tomato-novel/search/bigram";
import {
  handleGetBook,
  handleGetDirectory,
  handleSearchBookText,
} from "../../servers/tomato-novel/tools/public/book-chapter";
import {
  handleListCommunity,
} from "../../servers/tomato-novel/tools/public/community-read";
import { handleGetProgress, handlePutProgress } from "../../servers/tomato-novel/tools/user/progress";
import { handleListMarks } from "../../servers/tomato-novel/tools/user/marks-messages";
import { handleListShelf, handleUpdateShelf } from "../../servers/tomato-novel/tools/user/shelf";
import { handlePostCommunity } from "../../servers/tomato-novel/tools/user/community-write";
import {
  handleGetLibraryStatus,
  handleManageLibrary,
  handlePutMark,
  handleSearchLibrary,
} from "../../servers/tomato-novel/tools/local-handlers";
import { runArchiveSlice } from "../../servers/tomato-novel/archive/runner";
import {
  exportWeeklySnapshot,
  restoreWeeklySnapshot,
} from "../../servers/tomato-novel/archive/backup";
import { TomatoError } from "../../servers/tomato-novel/errors";
import type {
  LibraryBlobStore,
  TomatoToolContext,
} from "../../servers/tomato-novel/ports";

let mf: Miniflare;
let tdb: D1Database;
let store: LibraryBlobStore;
const r2Mem = new Map<string, Uint8Array>();

let seq = 1000;
function nextId(): string {
  seq += 100;
  return String(7422707300000000000n + BigInt(seq));
}
function bookId(): string {
  seq += 1;
  return String(7422807300000000000n + BigInt(seq));
}

let baseNow = Date.UTC(2027, 0, 4, 12, 0, 0);
function nowMs() {
  baseNow += 10_000;
  return baseNow;
}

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
      d1Databases: ["TOMATO_DB","LEGACY","PERF"],
      r2Buckets: ["LIBRARY"],
    }),
  );
  tdb = (await mf.getD1Database("TOMATO_DB")) as unknown as D1Database;
  await migrate(tdb, "TOMATO_DB");
  store = {
    async put(key, body, opts) {
      if (opts?.onlyIfAbsent !== false && r2Mem.has(key)) return false;
      r2Mem.set(key, new Uint8Array(body));
      return true;
    },
    async get(key) {
      const b = r2Mem.get(key);
      return b ? { key, bytes: b } : null;
    },
    async delete(keys) {
      for (const k of Array.isArray(keys) ? keys : [keys]) r2Mem.delete(k);
    },
    async list(prefix, _cursor, limit = 1000) {
      return {
        keys: [...r2Mem.keys()]
          .filter((k) => k.startsWith(prefix))
          .slice(0, limit),
        truncated: false,
      };
    },
  };
}, 60_000);

beforeEach(async () => {
  await tdb
    .prepare(
      "UPDATE tomato_app_state SET shelf_fetched_at = 0, progress_fetched_at = 0, marks_fetched_at = 0, batch_backoff_until = 0, last_batch_start_at = 0",
    )
    .run();
});

afterAll(async () => {
  await mf?.dispose();
});

function makeCtx(opts: {
  now?: () => number;
  pub?: Record<string, unknown>;
  usr?: Record<string, unknown>;
  db?: D1Database;
  verifyAccount?: TomatoToolContext["verifyAccount"];
}): TomatoToolContext {
  return {
    db: opts.db ?? tdb,
    library: store,
    api: { pub: opts.pub ?? {}, usr: opts.usr ?? {} } as any,
    signal: AbortSignal.timeout(30_000),
    now: opts.now ?? (() => baseNow),
    wakeArchive: async () => {},
    ...(opts.verifyAccount ? { verifyAccount: opts.verifyAccount } : {}),
  };
}

it.each([142, 2000])("bounds summary pagination reads for %i chapters", async (n) => {
  const book_id = bookId();
  const ids = Array.from({ length: n }, (_, i) => String(n * 10000 + i));
  await tdb.prepare(
    "INSERT INTO tomato_books(book_id,toc_item_ids,toc_fetched_at,created_at,updated_at) VALUES(?,?,?,1,1)",
  ).bind(book_id, JSON.stringify(ids), baseNow).run();
  await tdb.prepare(
    "INSERT INTO tomato_chapters(book_id,item_id,chapter_order,updated_at) SELECT ?,value,?-key,1 FROM json_each(?)",
  ).bind(book_id, n, JSON.stringify(ids)).run();
  const { Telemetry, traced } =
    await import("../../gateway/observability/telemetry");
  const telemetry = new Telemetry();
  const measured = meter(tdb, "bounds summary pagination");
  const db = traced({ TOMATO_DB: measured.db } as any, {
    call_id: "c",
    trace_id: "t",
    telemetry,
  }).TOMATO_DB;
  const summaries = async (_book: string, requested: string[]) => ({
    data: requested.map((item_id) => ({ item_id, summary: "摘" })),
    trace: [],
  });
  const ctx = makeCtx({ db, pub: { summaries } });
  for (const index of [0, n - 4, n - 1]) {
    telemetry.read = 0;
    const before = measured.cost.read;
    const page = await handleGetDirectory(
      {
        mode: "summaries",
        book_id,
        after_item_id: ids[index]!,
        limit: 50,
      },
      ctx,
    );
    const expected = ids.slice(index + 1, index + 51);
    expect(page).toMatchObject({
      chapters: expected.map((item_id) => ({ item_id, summary: "摘" })),
      returned: expected.length,
      has_more: index === 0,
      next_after_item_id: index === 0 ? ids[50] : null,
    });
    if (!index) console.info({ n, summaryReads: telemetry.read });
    expect(telemetry.read).toBeGreaterThan(0);
    expect(telemetry.read).toBeLessThan(5 * n + 200);
    expect(measured.cost.read - before).toBe(telemetry.read);
    expect(measured.cost.written).toBe(telemetry.written);
  }
});

it("bounds shelf and published toc reads on a 500-book shelf", async () => {
  const db = (await mf.getD1Database("PERF")) as unknown as D1Database;
  const { migrations } = await import("../migrations");
  const apply = (s: string) =>
    db.exec(s.replace(/^--.*$/gm, "").replaceAll("\n", " "));
  const sql = migrations("TOMATO_DB");
  for (const s of sql.slice(0, 2)) await apply(s);
  const now = 1700000000000;
  await db.batch([
    db.prepare(
      "WITH RECURSIVE n(i) AS (VALUES(10000) UNION ALL SELECT i+1 FROM n WHERE i<10499) INSERT INTO tomato_books(book_id,created_at,updated_at) SELECT i,1,1 FROM n",
    ),
    db.prepare(
      "INSERT INTO tomato_shelf(book_id,modify_time,synced_at,group_name) SELECT book_id,book_id,1,'g' FROM tomato_books",
    ),
    db.prepare(
      "WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<600) INSERT INTO tomato_chapters(book_id,item_id,chapter_order,active_r2_key,updated_at) SELECT book_id,book_id||printf('%04d',i),i,CASE WHEN i=1 THEN 'saved' END,1 FROM tomato_books CROSS JOIN n",
    ),
    db
      .prepare(
        "UPDATE tomato_books SET toc_fetched_at=?,toc_item_ids=(SELECT json_group_array(item_id ORDER BY chapter_order) FROM tomato_chapters WHERE book_id='10000') WHERE book_id='10000'",
      )
      .bind(now),
    db.prepare("UPDATE tomato_app_state SET shelf_fetched_at=?").bind(now),
  ]);
  const oldShelf = await Promise.all(
    [0, 450].map(async (offset) =>
      (
        await db.batch([
          db
            .prepare(
              "SELECT s.*,b.title,p.item_id,(SELECT COUNT(*) FROM tomato_chapters c WHERE c.book_id=b.book_id AND active_r2_key IS NOT NULL) AS archived FROM tomato_shelf s LEFT JOIN tomato_books b ON b.book_id=s.book_id LEFT JOIN tomato_progress p ON p.book_id=s.book_id AND p.synced_at>=0 WHERE in_shelf=1 AND s.synced_at>=0 ORDER BY s.modify_time DESC,s.book_id LIMIT 30 OFFSET ?",
            )
            .bind(offset),
          db.prepare(
            "SELECT COUNT(*) FROM tomato_shelf WHERE in_shelf=1 AND synced_at>=0",
          ),
          db.prepare(
            "SELECT DISTINCT group_name FROM tomato_shelf WHERE in_shelf=1 AND synced_at>=0 AND group_name!='' ORDER BY group_name LIMIT 50",
          ),
        ])
      ).reduce((n, r) => n + r.meta.rows_read, 0),
    ),
  );
  const source =
    " FROM json_each((SELECT toc_item_ids FROM tomato_books WHERE book_id='10000')) m JOIN tomato_chapters c ON c.item_id=m.value WHERE c.book_id='10000'";
  const oldToc = (
    await db.batch([
      db.prepare("SELECT COUNT(*),COUNT(active_r2_key)" + source),
      db.prepare(
        "SELECT item_id,title,active_r2_key" +
          source +
          " ORDER BY m.key LIMIT 30",
      ),
    ])
  ).reduce((n, r) => n + r.meta.rows_read, 0);
  for (const s of sql.slice(2)) await apply(s);
  const measured = meter(db, "500-book shelf", [
    "tomato_chapters",
    "tomato_shelf",
  ]);
  const t = measured.cost;
  const ctx = makeCtx({ db: measured.db, now: () => now });
  const reads = [];
  for (const offset of [0, 450]) {
    t.read = 0;
    const r = await handleListShelf({ offset, limit: 30 }, ctx);
    expect(r).toMatchObject({ total: 500, groups: ["g"], returned: 30 });
    expect(r.items[0]).toMatchObject({
      book_id: String(10499 - offset),
      archived_chapters: 1,
    });
    reads.push(t.read);
  }
  await measured.explain();
  t.read = 0;
  const toc = await handleGetDirectory(
    { mode: "toc", book_id: "10000", limit: 30 },
    ctx,
  );
  expect(toc).toMatchObject({
    total_chapters: 600,
    archived_chapters: 1,
    returned: 30,
  });
  console.info({ oldShelf, reads, oldToc, toc: t.read });
  expect(reads[0]!).toBeGreaterThan(0);
  expect(reads[1]!).toBeLessThan(2 * reads[0]!);
  expect(Math.max(...reads)).toBeLessThan(Math.min(...oldShelf) * 0.1);
  expect(t.read).toBeGreaterThan(0);
  expect(t.read).toBeLessThan(oldToc * 0.1);
  expect(()=>within(oldToc,5*600+199,"old toc")).toThrow();
  within(t.read,5*600+199,"published toc");
  await db
    .prepare(
      "UPDATE tomato_chapters SET book_id='10001' WHERE item_id='100000001'",
    )
    .run();
  expect(
    await handleGetDirectory({ mode: "toc", book_id: "10000", limit: 1 }, ctx),
  ).toMatchObject({
    total_chapters: 599,
    archived_chapters: 0,
    chapters: [{ order: 2 }],
  });
}, 30000);

function parsedBody(text: string) {
  const p = parseChapterHtml(
    `<p idx="0">${text}</p><p idx="2">林间清风与剑意同鸣，天地皆静。</p>`,
  );
  expect(p.valid).toBe(true);
  return p;
}

function tocItems(count: number, version = "v1") {
  const base = BigInt(nextId());
  return Array.from({ length: count }, (_, i) => ({
    item_id: String(base + BigInt(i)),
    title: `第${i + 1}章 山门风云`,
    order: i,
    volume_name: "正文卷",
    version,
  }));
}

it("P0-1 get_book detail binds book_id for cold, warm, stale fallback and preserves tags_json", async () => {
  const bid = bookId();
  let now = nowMs();
  const detailMock = vi.fn(async () => ({
    data: {
      book_id: bid,
      book_name: "北境剑歌",
      author: "作家甲",
      author_id: "998877",
      tags: ["玄幻", "剑修"],
      serial_count: 12,
      creation_status: 1,
      abstract: "少年持剑入北境",
    },
    trace: ["API-088:0"],
  }));
  const ctx = makeCtx({ now: () => now, pub: { bookDetail: detailMock } });

  const cold: any = await handleGetBook({ view: "detail", book_id: bid }, ctx);
  expect(cold.book?.title).toBe("北境剑歌");
  expect(cold.book?.tags).toEqual(["玄幻", "剑修"]);
  expect(cold.source).toBe("upstream");

  // Non-detail upsert without tags must not wipe stored tags_json.
  await upsertBooks(
    tdb,
    [
      {
        book_id: bid,
        title: "北境剑歌",
        author: "作家甲",
        cover_url: "",
        abstract: "",
        category: "",
      },
    ],
    now + 10,
  );
  const tagRow = await tdb
    .prepare("SELECT tags_json, author_id FROM tomato_books WHERE book_id = ?")
    .bind(bid)
    .first<{ tags_json: string; author_id: string }>();
  expect(JSON.parse(tagRow!.tags_json)).toEqual(["玄幻", "剑修"]);

  const warm: any = await handleGetBook({ view: "detail", book_id: bid }, ctx);
  expect(warm.book?.title).toBe("北境剑歌");
  expect(detailMock).toHaveBeenCalledTimes(1);
  expect(warm.freshness.cached).toBe(true);

  now += 3 * 3600 * 1000;
  detailMock.mockRejectedValueOnce(
    new TomatoError("REQUEST_FAILED", "network down"),
  );
  const fallback: any = await handleGetBook(
    { view: "detail", book_id: bid },
    ctx,
  );
  expect(fallback.book?.title).toBe("北境剑歌");
  expect(fallback.stale).toBe(true);
  expect(fallback.degraded).toBe(true);
}, 60_000);

it("P1-6 get_book subview validation, local author_id priority and related pagination fields", async () => {
  const bid = bookId();
  await upsertBooks(
    tdb,
    [
      {
        book_id: bid,
        title: "作者本地书",
        author: "本地作者",
        author_id: "777888",
        cover_url: "",
        abstract: "",
        category: "",
      },
    ],
    nowMs(),
  );
  const calls: Array<{ view: string; args: any }> = [];
  const bookDetail = vi.fn();
  const bookView = vi.fn(async (view: string, a: any) => {
    calls.push({ view, args: a });
    if (view === "author")
      return {
        data: {
          user_id: "777888",
          user_name: "本地作者",
          author_desc: "简介",
          author_book_info: [],
        },
        trace: [],
      };
    if (view === "related")
      return {
        data: {
          list: [
            {
              book_id: nextId(),
              book_name: "相似书甲",
              author: "乙",
            },
            {
              book_id: nextId(),
              book_name: "相似书乙",
              author: "丙",
            },
          ],
        },
        trace: [],
      };
    if (view === "urge") return { data: { total_count: 9 }, trace: [] };
    return { data: { share_url: "https://example.invalid" }, trace: [] };
  });
  const ctx = makeCtx({ pub: { bookDetail, bookView } });

  for (const view of [
    "related",
    "author",
    "share",
    "short_story",
    "urge",
    "short_url",
  ] as const) {
    await expect(
      handleGetBook({ view, book_id: undefined }, ctx),
    ).rejects.toMatchObject({ code: "INVALID_ARGUMENTS" });
  }
  await expect(
    handleGetBook(
      { view: "short_url", book_id: bid, url: "https://evil.example/wap/x" },
      ctx,
    ),
  ).rejects.toMatchObject({ code: "INVALID_ARGUMENTS" });

  const author: any = await handleGetBook(
    { view: "author", book_id: bid },
    ctx,
  );
  expect(author.author?.author_id).toBe("777888");
  expect(bookDetail).not.toHaveBeenCalled();
  expect(calls.find((c) => c.view === "author")!.args.author_id).toBe(
    "2_777888",
  );

  const related: any = await handleGetBook(
    { view: "related", book_id: bid, limit: 1 },
    ctx,
  );
  expect(related.returned).toBe(1);
  expect(related.has_more).toBe(true);
  expect(related.next_offset).toBe(1);
  const related2: any = await handleGetBook(
    { view: "related", book_id: bid, offset: 1, limit: 1 },
    ctx,
  );
  expect(related2.related_books[0].book_id).not.toBe(
    related.related_books[0].book_id,
  );
  expect(related2.has_more).toBe(false);
  expect(related2.next_offset).toBeNull();

  // urge auto-resolves item_id from local chapters and validates when none exist.
  const bidNoCh = bookId();
  await expect(
    handleGetBook({ view: "urge", book_id: bidNoCh }, ctx),
  ).rejects.toMatchObject({ code: "INVALID_ARGUMENTS" });
  const items = tocItems(2);
  await syncDirectoryRows(tdb, bid, items, "toc", nowMs());
  const urge: any = await handleGetBook({ view: "urge", book_id: bid }, ctx);
  expect(urge.urge?.item_id).toBe(items[1]!.item_id);
}, 60_000);

it("P1-6 short_url valid changdunovel wap URL passes handler validation", async () => {
  const bookView = vi.fn(async () => ({
    data: { short_url: "https://changdunovel.com/t/Zz9/" },
    trace: [],
  }));
  const ctx = makeCtx({ pub: { bookView } });
  const url = "https://changdunovel.com/wap/share-v2.html?book_id=123";
  const r: any = await handleGetBook(
    { view: "short_url", url, book_id: undefined },
    ctx,
  );
  expect(r.short_url).toBe("https://changdunovel.com/t/Zz9/");
  expect(bookView).toHaveBeenCalledTimes(1);
}, 60_000);

it("P0-2 list_marks remote/all SQL bindings, local-only books merge with titles, and F5 window", async () => {
  const bidRemote = bookId();
  const bidLocalOnly = bookId();
  await upsertBooks(
    tdb,
    [
      {
        book_id: bidLocalOnly,
        title: "纯本地笔记之书",
        author: "甲",
        cover_url: "",
        abstract: "",
        category: "",
      },
    ],
    nowMs(),
  );
  const itemRemote = nextId();
  const itemLocal = nextId();
  await tdb
    .prepare(
      "INSERT OR IGNORE INTO tomato_books (book_id, title, created_at, updated_at) VALUES (?, '远端书甲', 1, 1)",
    )
    .bind(bidRemote)
    .run();
  // Give remote book a distinct title in tomato_books.
  await tdb
    .prepare("UPDATE tomato_books SET title = '远端书甲标题' WHERE book_id = ?")
    .bind(bidRemote)
    .run();

  let now = nowMs();
  const marksRemote = vi.fn(async (kind: string) => {
    if (kind === "books")
      return {
        json: {
          code: 0,
          data: {
            personal_bookmark_data: [
              {
                data: { book_id: bidRemote, book_name: "远端书甲标题" },
                underline_num: 2,
              },
            ],
          },
        },
        trace: ["API-144:0"],
      };
    return {
      json: {
        code: 0,
        data: {
          bookmark_data: [
            {
              bookmark_id: "1885918999000001",
              book_id: bidRemote,
              item_id: itemRemote,
              para_content: "远端划线原文内容",
              bookmark_form_type: 2,
              para_index: 4,
            },
          ],
          has_more: false,
        },
      },
      trace: ["API-145:0"],
    };
  });
  const ctx = makeCtx({ now: () => now, usr: { marksRemote } });

  await handlePutMark(
    {
      action: "upsert",
      kind: "note",
      book_id: bidLocalOnly,
      item_id: itemLocal,
      para_index: 6,
      note_text: "只属于本地的一本书笔记",
    },
    ctx,
  );

  const remoteItems: any = await handleListMarks(
    { view: "items", origin: "remote", kind: "all", book_id: bidRemote },
    ctx,
  );
  expect(remoteItems.items?.length).toBe(1);
  expect(remoteItems.items?.[0]?.origin).toBe("remote");

  const allItems: any = await handleListMarks(
    { view: "items", origin: "all", kind: "all", book_id: bidRemote },
    ctx,
  );
  expect(allItems.items?.length).toBe(1);

  const itemCalls = () =>
    marksRemote.mock.calls.filter((c) => c[0] === "items").length;
  const beforeCount = itemCalls();
  now += 60_000; // inside 10-minute F5 window
  await handleListMarks(
    { view: "items", origin: "remote", kind: "all", book_id: bidRemote },
    ctx,
  );
  expect(itemCalls()).toBe(beforeCount);

  await handleListMarks(
    {
      view: "items",
      origin: "remote",
      kind: "all",
      book_id: bidRemote,
      force_refresh: true,
    },
    ctx,
  );
  expect(itemCalls()).toBe(beforeCount + 1);

  const booksView: any = await handleListMarks(
    { view: "books", origin: "all", limit: 100 },
    ctx,
  );
  const localBook = booksView.books?.find(
    (b: any) => b.book_id === bidLocalOnly,
  );
  expect(localBook).toBeTruthy();
  expect(localBook!.title).toBe("纯本地笔记之书");
  expect(localBook!.local_notes).toBe(1);
  const remoteBook = booksView.books?.find((b: any) => b.book_id === bidRemote);
  expect(remoteBook?.title).toBeTruthy();

  const onlyLocal: any = await handleListMarks(
    { view: "books", origin: "local", limit: 100 },
    ctx,
  );
  expect(onlyLocal.books?.some((b: any) => b.book_id === bidLocalOnly)).toBe(
    true,
  );
  expect(
    onlyLocal.books?.every((b: any) => b.local_notes + b.local_bookmarks > 0),
  ).toBe(true);
}, 60_000);

it("P1-7 read_chapters empty upstream never deletes local rows and only non-empty replaces", async () => {
  const bid = bookId();
  let ids: string[] = [nextId(), nextId()];
  const progressList = vi.fn(async () => ({ list: ids, trace: [] }));
  const ctx = makeCtx({ usr: { progressList } });

  const first: any = await handleGetProgress(
    { view: "read_chapters", book_id: bid },
    ctx,
  );
  expect(first.read_item_ids).toEqual(ids);
  const countRows = async () =>
    (
      await tdb
        .prepare(
          "SELECT COUNT(*) AS n FROM tomato_read_chapters WHERE book_id = ?",
        )
        .bind(bid)
        .first<{ n: number }>()
    )?.n ?? 0;
  expect(await countRows()).toBe(2);

  ids = [];
  const empty: any = await handleGetProgress(
    { view: "read_chapters", book_id: bid, force_refresh: true },
    ctx,
  );
  expect(empty.degraded).toBe(true);
  expect(await countRows()).toBe(2);

  const secondId = nextId();
  ids = [secondId];
  const nonEmpty: any = await handleGetProgress(
    { view: "read_chapters", book_id: bid, force_refresh: true },
    ctx,
  );
  expect(nonEmpty.read_item_ids).toEqual([secondId]);
  expect(await countRows()).toBe(1);
}, 60_000);

it("P1-5 add_reply backfills book_id from tomato_chapters and rejects unresolved book_id", async () => {
  const bid = bookId();
  const items = tocItems(2);
  await syncDirectoryRows(tdb, bid, items, "toc", nowMs());
  const communityWrite = vi.fn(async (_action: string, _args: any) => ({
    data: { ok: true, comment_id: "c-new" },
    trace: [],
  }));
  const progressUpload = vi.fn();
  const ctx = makeCtx({ usr: { communityWrite, progressUpload } });
  const wrong = { book_id: bookId(), item_id: items[0]!.item_id };
  await expect(
    handlePutProgress({ ...wrong, paragraph_id: 1, total_paragraphs: 5 }, ctx),
  ).rejects.toMatchObject({ code: "INVALID_ARGUMENTS" });
  await expect(
    handlePostCommunity(
      { ...wrong, action: "add_para_comment", para_index: 1, text: "test" },
      ctx,
    ),
  ).rejects.toMatchObject({ code: "INVALID_ARGUMENTS" });
  expect(communityWrite).not.toHaveBeenCalled();
  expect(progressUpload).not.toHaveBeenCalled();

  const r: any = await handlePostCommunity(
    {
      action: "add_reply",
      item_id: items[0]!.item_id,
      reply_to_comment_id: "c-parent",
      reply_to_user_id: "123456",
      text: "回复楼主的内容",
    },
    ctx,
  );
  expect(r.ok).toBe(true);
  expect(communityWrite.mock.calls[0]![1].book_id).toBe(bid);

  await expect(
    handlePostCommunity(
      {
        action: "add_reply",
        item_id: nextId(),
        reply_to_comment_id: "c-parent",
        reply_to_user_id: "123456",
        text: "回复内容",
      },
      ctx,
    ),
  ).rejects.toMatchObject({ code: "INVALID_ARGUMENTS" });
  expect(communityWrite).toHaveBeenCalledTimes(1);
}, 60_000);

it("P1-4 list_community cursor roundtrip, author_user_id, local book_id lookup and validation", async () => {
  const bid = bookId();
  const items = tocItems(2);
  await syncDirectoryRows(tdb, bid, items, "v-toc-9", nowMs());
  const calls: any[] = [];
  const communityRead = vi.fn(async (kind: string, a: any) => {
    calls.push({ kind, args: { ...a } });
    if (kind === "para_counts")
      return {
        json: { code: 0, data: { data: { 0: 5, 2: 9, 4: 1 } } },
        trace: [],
      };
    const page2 = a.cursor === "RAW-PAGE-2";
    return {
      json: {
        code: 0,
        data: {
          data_list: [
            {
              comment: {
                comment_id: page2 ? "cm-2" : "cm-1",
                text: page2 ? "第二页书评" : "第一页书评",
                user_id: page2 ? 222222 : 111111,
              },
            },
          ],
          common_list_info: {
            total: 3,
            cursor: page2 ? "RAW-PAGE-3" : "RAW-PAGE-2",
          },
        },
      },
      trace: [],
    };
  });
  const ctx = makeCtx({ pub: { communityRead } });

  const p1: any = await handleListCommunity(
    { kind: "book_reviews", book_id: bid, limit: 1 },
    ctx,
  );
  expect(p1.has_more).toBe(true);
  expect(p1.next_cursor).toBeTruthy();
  expect(p1.comments?.[0]?.author_user_id).toBe("111111");

  const p2: any = await handleListCommunity(
    {
      kind: "book_reviews",
      book_id: bid,
      limit: 1,
      cursor: p1.next_cursor ?? undefined,
    },
    ctx,
  );
  expect(p2.comments?.[0]?.comment_id).toBe("cm-2");
  expect(calls[1].args.cursor).toBe("RAW-PAGE-2");
  expect(calls[1].args.offset).toBe(1);

  await expect(
    handleListCommunity(
      { kind: "book_reviews", book_id: bid, cursor: "garbage-not-json" },
      ctx,
    ),
  ).rejects.toMatchObject({ code: "INVALID_ARGUMENTS" });

  // chapter_comments auto-fills book_id from local tomato_chapters.
  await handleListCommunity(
    { kind: "chapter_comments", item_id: items[0]!.item_id },
    ctx,
  );
  expect(calls.at(-1)!.args.book_id).toBe(bid);
  expect(calls.at(-1)!.args.item_version).toBe("v1");

  await expect(
    handleListCommunity({ kind: "chapter_comments" }, ctx),
  ).rejects.toMatchObject({ code: "INVALID_ARGUMENTS" });
  await expect(
    handleListCommunity(
      { kind: "para_comments", item_id: items[0]!.item_id },
      ctx,
    ),
  ).rejects.toMatchObject({ code: "INVALID_ARGUMENTS" });
  await expect(
    handleListCommunity({ kind: "circle_forum", book_id: bid }, ctx),
  ).rejects.toMatchObject({ code: "INVALID_ARGUMENTS" });
  await expect(
    handleListCommunity({ kind: "replies", book_id: bid }, ctx),
  ).rejects.toMatchObject({ code: "INVALID_ARGUMENTS" });

  const counts: any = await handleListCommunity(
    { kind: "para_counts", item_id: items[0]!.item_id, limit: 1 },
    ctx,
  );
  expect(counts.para_counts?.length).toBe(3);
  expect(counts.has_more).toBe(false);
  expect(counts.next_cursor).toBeNull();
  expect(counts.next_offset).toBeNull();
}, 60_000);

it("persists a direct book review array in a real D1 snapshot", async () => {
  const bid = bookId();
  const json = { code: 0, data: [{ comment_id: "123", text: "example" }] };
  const ctx = makeCtx({ pub: { communityRead: async () => ({ json, trace: [] }) } });
  const result = await handleListCommunity({ kind: "book_reviews", book_id: bid }, ctx);
  expect(result).toMatchObject({ returned: 1, comments: json.data });
  const row = await tdb.prepare("SELECT payload_json FROM tomato_snapshots WHERE entity_id = ?")
    .bind(bid).first<{ payload_json: string }>();
  expect(JSON.parse(row!.payload_json)).toMatchObject({ returned: 1, comments: json.data });
  expect(rawCommunityListLength(json, "book_reviews")).toBe(1);
});

it("refetches unproven legacy summaries and rejects a mismatched cache key", async () => {
  const book_id = bookId(),
    item_id = nextId();
  const db = (await mf.getD1Database("LEGACY")) as unknown as D1Database;
  let initial = true;
  await migrate(
    {
      async exec(sql) {
        await db.exec(sql);
        if (!initial) return;
        initial = false;
        await db.batch([
          db
            .prepare(
              "INSERT INTO tomato_books(book_id,created_at,updated_at) VALUES(?,1,1)",
            )
            .bind(book_id),
          db
            .prepare(
              "INSERT INTO tomato_chapters(book_id,item_id,chapter_order,upstream_version,summary_text,summary_fetched_at,active_r2_key,updated_at) VALUES(?,?,0,'v1',?,1,'archive',1)",
            )
            .bind(book_id, item_id, "旧".repeat(1000)),
          db
            .prepare(
              "INSERT INTO tomato_marks(id,origin,kind,book_id,item_id,note_text,created_at,updated_at) VALUES('note','local','note',?,?,'kept',1,1)",
            )
            .bind(book_id, item_id),
          db
            .prepare(
              "UPDATE tomato_chapters SET upstream_version='v2' WHERE item_id=?",
            )
            .bind(item_id),
        ]);
      },
    },
    "TOMATO_DB",
  );
  const summary = "新".repeat(1200);
  const summaries = vi.fn(async () => ({
    data: [{ item_id, summary }],
    trace: [],
  }));
  const ctx = makeCtx({ db, pub: { summaries } });
  const args = { mode: "summaries" as const, book_id, item_ids: [item_id] };
  for (let pass = 0; pass < 2; pass++) {
    for (let read = 0; read < 2; read++)
      expect((await handleGetDirectory(args, ctx)).chapters[0]).toMatchObject({
        summary,
        summary_truncated: false,
        archived: true,
      });
    expect(summaries).toHaveBeenCalledTimes(pass + 1);
    expect(
      await db
        .prepare("SELECT note_text FROM tomato_marks WHERE item_id=?")
        .bind(item_id)
        .first("note_text"),
    ).toBe("kept");
    expect(
      await db
        .prepare(
          "SELECT summary_text,active_r2_key FROM tomato_chapters WHERE item_id=?",
        )
        .bind(item_id)
        .first(),
    ).toEqual({ summary_text: summary, active_r2_key: "archive" });
    if (!pass)
      await db
        .prepare(
          "UPDATE tomato_chapters SET upstream_version='v3',summary_text='stale' WHERE item_id=?",
        )
        .bind(item_id)
        .run();
  }
});

it("anchors only in the last published order and force refresh discovers a new tail", async () => {
  const book_id = bookId(),
    items = tocItems(5);
  const ids = items.map((c) => c.item_id);
  await syncDirectoryRows(tdb, book_id, items.slice(0, 4), "a", nowMs());
  await tdb
    .prepare("UPDATE tomato_chapters SET active_r2_key='keep' WHERE item_id=?")
    .bind(ids[1])
    .run();
  const current = [items[2]!, items[0]!, items[3]!].map((c, order) => ({
    ...c,
    order,
  }));
  await syncDirectoryRows(tdb, book_id, current, "b", nowMs());
  const directory = vi.fn(async () => ({
    items: [...current, items[4]!],
    tocMd5: "c",
    trace: [],
  }));
  const ctx = makeCtx({
    pub: { directory, summaries: async () => ({ data: [], trace: [] }) },
  });
  const range = (i: number, force_refresh = false) =>
    handleGetDirectory(
      { mode: "summaries", book_id, after_item_id: ids[i]!, force_refresh },
      ctx,
    );
  await expect(range(1)).rejects.toMatchObject({ code: "INVALID_ARGUMENTS" });
  expect((await range(2)).chapters.map((c) => c.item_id)).toEqual([
    ids[0],
    ids[3],
  ]);
  expect(
    (await handleGetDirectory({ book_id }, ctx)).chapters.map((c) => c.item_id),
  ).toEqual([ids[2], ids[0], ids[3]]);
  expect(await range(3)).toMatchObject({
    returned: 0,
    has_more: false,
    next_after_item_id: null,
  });
  expect(directory).not.toHaveBeenCalled();
  expect(await range(3, true)).toMatchObject({
    returned: 1,
    chapters: [{ item_id: ids[4] }],
  });
  expect(directory).toHaveBeenCalledOnce();
  expect(await range(4)).toMatchObject({
    returned: 0,
    has_more: false,
    next_after_item_id: null,
  });
  expect(
    await tdb
      .prepare("SELECT active_r2_key FROM tomato_chapters WHERE item_id=?")
      .bind(ids[1])
      .first("active_r2_key"),
  ).toBe("keep");
});

it("inlines 39 long-title summaries through Code Mode on both cold and warm reads", async () => {
  const book_id = bookId(),
    items = tocItems(40).map((c) => ({
      ...c,
      title: mixed.repeat(60),
      volume_name: "卷".repeat(20),
    }));
  const summaries = vi.fn(async () => ({
    data: items
      .slice(1)
      .map(({ item_id }) => ({ item_id, summary: mixed.repeat(600) })),
    trace: [],
  }));
  const ctx = makeCtx({
    pub: {
      summaries,
      directory: async () => ({ items, tocMd5: "a", trace: [] }),
    },
  });
  const args = {
    book_id,
    mode: "summaries" as const,
    after_item_id: items[0]!.item_id,
  };
  const spill = vi.fn(async () => ({ file_id: "unused", expires_at: 0 }));
  for (let pass = 0; pass < 2; pass++) {
    const page = await handleGetDirectory(args, ctx);
    bytes(
      { value: page, logs: [] },
      30 * 1024,
      evidence("39 long-title", 39, pass, "summary", 30720),
    );
    const output = await runCode(
      "return await hub.tomato_novel.get_directory(" +
        JSON.stringify(args) +
        ")",
      async () =>
        Response.json({ result: { content: [], structuredContent: page } }),
      undefined,
      undefined,
      undefined,
      spill,
    );
    expect(spill).not.toHaveBeenCalled();
    expect(output.structuredContent).toEqual({
      value: JSON.parse(JSON.stringify(page)),
      logs: [],
    });
    expect(
      Buffer.byteLength(JSON.stringify(output.structuredContent)),
    ).toBeLessThan(32 * 1024);
    expect(page.chapters.map((c) => c.item_id)).toEqual(
      items.slice(1).map((c) => c.item_id),
    );
    expect(
      page.chapters.every(
        (c) => "summary" in c && c.summary && c.summary_truncated,
      ),
    ).toBe(true);
    expect(page.has_more).toBe(false);
  }
  expect(summaries).toHaveBeenCalledOnce();
  const toc = await handleGetDirectory(
    { mode: "toc", book_id, limit: 40 },
    ctx,
  );
  bytes(toc.chapters, 18000, evidence("39 long-title", 40, 2, "toc", 18000));
  expect(toc.next_offset).toBe(toc.returned);
  expect(toc.returned).toBeLessThan(40);
  const rest = await handleGetDirectory(
    { mode: "toc", book_id, offset: toc.returned },
    ctx,
  );
  expect([...toc.chapters, ...rest.chapters].map((c) => c.item_id)).toEqual(
    items.map((c) => c.item_id),
  );
});

it("keeps TOC bytes independent from summaries and pages strictly after the anchor", async () => {
  const book_id = bookId(),
    items = tocItems(40).map((item) => ({ ...item, content_md5: "h" }));
  const ids = items.map((i) => i.item_id);
  const directory = vi.fn(async () => ({ items, tocMd5: "toc", trace: [] }));
  const full = "摘".repeat(1200);
  const summaries = vi.fn(async (_book: string, requested: string[]) => ({
    data: requested.map((item_id) => ({ item_id, summary: full })).reverse(),
    trace: [],
  }));
  const ctx = makeCtx({ pub: { directory, summaries } });
  const range = { book_id, mode: "summaries" as const, after_item_id: ids[0]! };
  const page = await handleGetDirectory({ ...range, limit: 1 }, ctx);
  expect(directory).toHaveBeenCalledOnce();
  expect(page).toMatchObject({
    returned: 1,
    has_more: true,
    next_after_item_id: ids[1],
    chapters: [
      { item_id: ids[1], summary: expect.any(String), summary_truncated: true },
    ],
  });
  const toc = () => handleGetDirectory({ book_id, limit: 20 }, ctx);
  const before = await toc();
  expect(before).toMatchObject({ returned: 20, next_offset: 20 });
  const all = await handleGetDirectory(range, ctx);
  expect(all).toMatchObject({
    returned: 39,
    has_more: false,
    next_after_item_id: null,
  });
  expect(all.chapters.map((c) => c.item_id)).toEqual(ids.slice(1));
  expect(
    Buffer.byteLength(JSON.stringify({ value: all, logs: [] })),
  ).toBeLessThan(32 * 1024);
  expect(summaries).toHaveBeenLastCalledWith(book_id, ids.slice(2));
  expect(JSON.stringify(await toc())).toEqual(JSON.stringify(before));
  expect(
    await handleGetDirectory({ ...range, after_item_id: ids[1]! }, ctx),
  ).toMatchObject({ returned: 38 });
  expect(
    await handleGetDirectory({ ...range, after_item_id: ids.at(-1)! }, ctx),
  ).toMatchObject({ returned: 0, has_more: false, next_after_item_id: null });
  const exact = {
    mode: "summaries" as const,
    book_id,
    item_ids: [ids[2]!, ids[1]!],
  };
  expect((await handleGetDirectory(exact, ctx)).chapters).toMatchObject(
    exact.item_ids.map((item_id) => ({
      item_id,
      summary: full,
      summary_truncated: false,
    })),
  );
  expect(
    (await handleGetDirectory({ ...exact, max_summary_chars: 2 }, ctx))
      .chapters[0],
  ).toMatchObject({ summary: "摘摘", summary_truncated: true });
  expect(summaries).toHaveBeenCalledTimes(2);
  expect(directory).toHaveBeenCalledOnce();
  await handleGetDirectory({ ...exact, force_refresh: true }, ctx);
  expect(summaries).toHaveBeenCalledTimes(3);
  expect(summaries).toHaveBeenLastCalledWith(book_id, exact.item_ids);
  await tdb
    .prepare(
      "UPDATE tomato_chapters SET active_r2_key='archive' WHERE item_id=?",
    )
    .bind(ids[1])
    .run();
  for (const change of [{ version: "v2" }, { content_md5: "changed" }]) {
    Object.assign(items[1]!, change);
    await syncDirectoryRows(tdb, book_id, items, "toc", nowMs());
    expect(
      await tdb
        .prepare(
          "SELECT active_r2_key,summary_text,summary_fetched_at FROM tomato_chapters WHERE item_id=?",
        )
        .bind(ids[1])
        .first(),
    ).toEqual({
      active_r2_key: "archive",
      summary_text: null,
      summary_fetched_at: 0,
    });
    summaries.mockClear();
    await handleGetDirectory(exact, ctx);
    expect(summaries).toHaveBeenCalledExactlyOnceWith(book_id, [ids[1]]);
  }
  await tdb
    .prepare(
      "UPDATE tomato_chapters SET upstream_version='',content_md5='' WHERE item_id=?",
    )
    .bind(ids[2])
    .run();
  await handleGetDirectory(exact, ctx);
  expect(summaries).toHaveBeenLastCalledWith(book_id, [ids[2]]);
  await tdb
    .prepare(
      "UPDATE tomato_chapters SET upstream_version='fallback-2-4' WHERE item_id=?",
    )
    .bind(ids[2])
    .run();
  summaries.mockClear();
  await handleGetDirectory(exact, ctx);
  expect(summaries).toHaveBeenCalledExactlyOnceWith(book_id, [ids[2]]);
  await expect(
    handleGetDirectory({ ...range, after_item_id: "999" }, ctx),
  ).rejects.toThrow(/after_item_id/);
  const schema = tomatoTools.find(
    (t) => t.name === "get_directory",
  )!.inputSchemaObj;
  for (const args of [
    { ...exact, item_ids: [] },
    { ...exact, item_ids: undefined },
    { ...range, item_ids: ids },
    { ...range, limit: 51 },
    { ...exact, item_ids: Array(51).fill("1") },
  ]) {
    expect(schema.safeParse(args).success).toBe(false);
    await expect(handleGetDirectory(args, ctx)).rejects.toMatchObject({
      code: "INVALID_ARGUMENTS",
    });
  }
});

it("filters the bound shelf before pagination, prioritizes titles and breaks ties by book ID", async () => {
  const now = nowMs(),
    group_name = "合成分组",
    query = "蓝星";
  const ids = Array.from({ length: 8 }, () => bookId());
  const ctx = makeCtx({});
  ctx.account = {
    connected: true,
    connected_at: now,
    session_status: "active",
    account_id: null,
    display_name: null,
    last_verified_at: null,
  };
  await upsertBooks(
    tdb,
    ids.map((book_id, i) => ({
      book_id,
      title: i === 0 ? "" : i >= 3 ? query : "其他",
      author: i === 1 ? query : "作者",
      tags: i === 2 ? [query] : [],
      cover_url: "cover",
      abstract: "",
      category: "",
    })),
    now,
  );
  await tdb.batch(
    ids.map((id, i) =>
      tdb
        .prepare(
          "INSERT INTO tomato_shelf (book_id,group_name,in_shelf,modify_time,synced_at) VALUES(?,?,?,?,?)",
        )
        .bind(
          id,
          i === 5 ? "另组" : group_name,
          i === 6 ? 0 : 1,
          now,
          i === 7 ? now - 1 : now,
        ),
    ),
  );
  await tdb
    .prepare("UPDATE tomato_app_state SET shelf_fetched_at=? WHERE id=1")
    .bind(now)
    .run();
  const args = { query, group_name, limit: 2 };
  const page = await handleListShelf(args, ctx);
  expect(page).toMatchObject({
    total: 4,
    has_more: true,
    next_offset: 2,
    items: [{ book_id: ids[3] }, { book_id: ids[4] }],
  });
  expect(page.items[0]).not.toHaveProperty("cover_url");
  expect(await handleListShelf({ ...args, offset: 2 }, ctx)).toMatchObject({
    total: 4,
    has_more: false,
    next_offset: null,
    items: [{ book_id: ids[1] }, { book_id: ids[2] }],
  });
  expect(await handleListShelf({ query: group_name }, ctx)).toMatchObject({
    total: 5,
  });
  expect(await handleListShelf({ query: "未收录" }, ctx)).toMatchObject({
    total: 0,
    search_scope: expect.any(String),
  });
  expect(
    await handleListShelf({ group_name, include_meta: true, limit: 1 }, ctx),
  ).toMatchObject({
    total: 5,
    items: [{ book_id: ids[0], cover_url: "cover" }],
  });
  const schema = tomatoTools.find(
    (t) => t.name === "list_shelf",
  )!.inputSchemaObj;
  for (const args of [
    { book_ids: ids },
    { view: "shelf" as const, book_ids: ids },
  ]) {
    expect(schema.safeParse(args).success).toBe(false);
    await expect(handleListShelf(args, ctx)).rejects.toMatchObject({
      code: "INVALID_ARGUMENTS",
    });
  }
});

it("stores a direct API-092 summary array in exactly one chapter", async () => {
  const bid = bookId();
  const items = tocItems(2);
  await syncDirectoryRows(tdb, bid, items, "toc", nowMs());
  const item_id = items[1]!.item_id;
  const data = [{ item_id, summary: "example" }];
  const ctx = makeCtx({ pub: { summaries: async () => ({ data, trace: [] }) } });
  const result = await handleGetDirectory({ mode: "summaries", book_id: bid, item_ids: [item_id] }, ctx);
  expect(result.chapters).toMatchObject(data);
  const rows = await tdb.prepare("SELECT item_id FROM tomato_chapters WHERE book_id = ? AND summary_text = ?")
    .bind(bid, "example").all();
  expect(rows.results).toEqual([{ item_id }]);
});

it("preserves missing chapters in a partial API-092 summary array with item IDs", async () => {
  const bid = bookId();
  const items = tocItems(2);
  await syncDirectoryRows(tdb, bid, items, "toc", nowMs());
  const first = items[0]!.item_id;
  const second = items[1]!.item_id;
  await tdb.prepare("UPDATE tomato_chapters SET summary_text = ? WHERE item_id = ?")
    .bind("旧摘要", first).run();
  const data = [{ item_id: second, summary: "新摘要222" }];
  const ctx = makeCtx({ pub: { summaries: async () => ({ data, trace: [] }) } });
  const result = await handleGetDirectory(
    { mode: "summaries", book_id: bid, item_ids: [first, second] },
    ctx,
  );
  expect(result.chapters).toMatchObject([{ item_id: first }, data[0]]);
  expect(result.chapters[0]).not.toHaveProperty("summary");
  const rows = await tdb.prepare("SELECT item_id, summary_text FROM tomato_chapters WHERE book_id = ?")
    .bind(bid).all();
  expect(rows.results).toEqual(expect.arrayContaining([
    { item_id: first, summary_text: "旧摘要" },
    { item_id: second, summary_text: "新摘要222" },
  ]));
});

it("reads direct topic and highlight arrays", () => {
  const topics = [{ topic_id: "123", title: "example" }];
  expect(parseTopics({ data: topics })).toEqual(topics);
  expect(parseHighlights({ data: [{ content: "example" }] }, false)).toEqual([{ text: "example" }]);
});

it("reads nonzero paragraph counts from an indexed array", () => {
  expect(parseParaCounts({ code: 0, data: { data: [0, 3] } })).toEqual([{ para_index: 1, count: 3 }]);
});

it("progress and shelf writes refresh business time even for identical arguments", async () => {
  let now = nowMs();
  const progressUpload = vi.fn(async () => ({ trace: [] }));
  const shelfWrite = vi.fn(async () => ({ trace: [] }));
  const ctx = makeCtx({ now: () => now, usr: { progressUpload, shelfWrite } });
  const book_id = bookId();
  const args = { book_id, item_id: nextId(), paragraph_id: 1 };
  const newer = { ...args, item_id: nextId() };
  await handlePutProgress(newer, ctx);
  for (let i = 0; i < 2; i++) {
    now += 1000;
    await handlePutProgress(args, ctx);
    expect(progressUpload).toHaveBeenLastCalledWith(
      expect.objectContaining({ read_timestamp_ms: now }),
    );
    await handleUpdateShelf({ action: "add", book_ids: [book_id] }, ctx);
    expect(shelfWrite).toHaveBeenLastCalledWith("add", [book_id], { now });
    expect(
      await tdb
        .prepare("SELECT modify_time FROM tomato_shelf WHERE book_id=?")
        .bind(book_id)
        .first("modify_time"),
    ).toBe(now);
  }
  await handlePutProgress({ ...newer, read_timestamp_ms: now - 1 }, ctx);
  expect(
    await tdb
      .prepare(
        "SELECT item_id, read_timestamp_ms FROM tomato_progress WHERE book_id=?",
      )
      .bind(book_id)
      .first(),
  ).toEqual({ item_id: args.item_id, read_timestamp_ms: now });
  await expect(
    handleUpdateShelf(
      {
        action: "add_chase",
        book_ids: Array.from({ length: 6 }, () => bookId()),
      },
      ctx,
    ),
  ).rejects.toThrow(/5 本/);
  expect(shelfWrite).toHaveBeenCalledTimes(2);
});

it("put_mark schema preserves existing kinds and only defaults new records", async () => {
  const tool = tomatoTools.find((t) => t.name === "put_mark")!;
  const ctx = makeCtx({});
  const book_id = bookId();
  const put = (args: object) =>
    handlePutMark(
      tool.inputSchemaObj.parse({ action: "upsert", ...args }),
      ctx,
    );
  for (const kind of ["bookmark", "highlight", undefined] as const) {
    const { mark_id } = await put({ book_id, kind });
    const check = async (expected: "bookmark" | "highlight" | "note") => {
      const result = await handleListMarks(
        { view: "items", origin: "local", book_id, kind: expected },
        ctx,
      );
      expect(result).toMatchObject({
        items: expect.arrayContaining([
          expect.objectContaining({ id: mark_id, kind: expected }),
        ]),
      });
    };
    await put({ mark_id, tags: ["山"] });
    await check(kind ?? "note");
    await put({ mark_id, kind: "highlight" });
    await check("highlight");
    expect(() => put({ scope: "remote", mark_id })).toThrow(/不支持按编号覆盖/);
    await expect(handlePutMark({action:"upsert",scope:"remote",mark_id},ctx)).rejects.toThrow(/不支持按编号覆盖/);
  }
});

it("Additional real D1 handlers: get_directory item_info/summaries, search_book_text, put_progress, update_shelf", async () => {
  const bid = bookId();
  const items = tocItems(2);
  await syncDirectoryRows(tdb, bid, items, "toc", nowMs());
  const ctx = makeCtx({
    pub: {
      async itemInfo(ids: string[]) {
        return {
          data: ids.map((id, i) => ({
            item_id: id,
            title: `章${i}`,
            order: i,
            version: "v1",
          })),
          trace: [],
        };
      },
      async summaries() {
        return {
          data: {
            [items[0]!.item_id]: {
              summary: "本章精炼摘要内容",
              title: "第一章",
            },
          },
          trace: [],
        };
      },
      async searchBookText() {
        return {
          json: {
            code: 0,
            data: {
              search_result: [
                {
                  item_id: items[0]!.item_id,
                  title: "第一章",
                  content: "命中片段文本",
                },
              ],
              total: 1,
            },
          },
          trace: [],
        };
      },
    },
    usr: {
      async progressUpload() {
        return { trace: [] };
      },
      async shelfWrite() {
        return { trace: [] };
      },
    },
  });

  await expect(
    handleGetDirectory({ mode: "item_info" }, ctx),
  ).rejects.toMatchObject({
    code: "INVALID_ARGUMENTS",
  });
  const info: any = await handleGetDirectory(
    { mode: "item_info", item_ids: [items[0]!.item_id] },
    ctx,
  );
  expect(info.chapters?.length).toBe(1);

  await expect(
    handleGetDirectory(
      { mode: "summaries", item_ids: [items[0]!.item_id] },
      ctx,
    ),
  ).rejects.toMatchObject({ code: "INVALID_ARGUMENTS" });
  const sums: any = await handleGetDirectory(
    { mode: "summaries", book_id: bid, item_ids: [items[0]!.item_id] },
    ctx,
  );
  expect(sums.chapters?.[0]?.summary).toContain("精炼摘要");
  const chRow = await tdb
    .prepare("SELECT summary_text FROM tomato_chapters WHERE item_id = ?")
    .bind(items[0]!.item_id)
    .first<{ summary_text: string }>();
  expect(chRow?.summary_text).toContain("精炼摘要");

  const st: any = await handleSearchBookText(
    { book_id: bid, query: "命中" },
    ctx,
  );
  expect(st.items.length).toBe(1);
  expect(st.source).toBe("upstream");
  expect(typeof st.local_fulltext_available).toBe("boolean");

  const pp: any = await handlePutProgress(
    {
      item_id: items[0]!.item_id,
      paragraph_id: 2,
    },
    ctx,
  );
  expect(pp.book_id).toBe(bid);
  expect(pp.paragraph_id).toBe(2);
  expect(pp.synced_to_app).toBe(true);

  await handleUpdateShelf({ action: "add", book_ids: [bid] }, ctx);
  await handleUpdateShelf(
    { action: "move_group", book_ids: [bid], group_name: "剑修书架" },
    ctx,
  );
  const shelfRow = await tdb
    .prepare("SELECT group_name, in_shelf FROM tomato_shelf WHERE book_id = ?")
    .bind(bid)
    .first<{ group_name: string; in_shelf: number }>();
  expect(shelfRow?.group_name).toBe("剑修书架");
  expect(shelfRow?.in_shelf).toBe(1);
  await handleUpdateShelf({ action: "remove", book_ids: [bid] }, ctx);
}, 60_000);

it("list_shelf serial_count, real history archived_chapters and P2-8 large shelf non-clobbering sync", async () => {
  const bid = bookId();
  await upsertBooks(
    tdb,
    [
      {
        book_id: bid,
        title: "完整连载书",
        author: "甲",
        cover_url: "",
        abstract: "",
        category: "",
        chapter_count: 42,
      },
    ],
    nowMs(),
  );
  const items = tocItems(3);
  await syncDirectoryRows(tdb, bid, items, "toc", nowMs());
  await tdb
    .prepare("UPDATE tomato_books SET chapter_count = 42 WHERE book_id = ?")
    .bind(bid)
    .run();
  await saveChapterBody(tdb, store, {
    bookId: bid,
    itemId: items[0]!.item_id,
    title: items[0]!.title,
    upstreamVersion: "v1",
    sourceRoute: "104",
    parsed: parsedBody("宁姚提剑走过长城头，天地剑气纵横三千里。"),
    now: nowMs(),
  });

  const shelfArr = [
    { book_id: bid, group_id: "g1", group_name: "默认", modify_time: nowMs() },
  ];
  let shelfPayload = shelfArr;
  Object.assign(shelfArr[0]!, { asterisked: true, tags: ["随读"] });
  const ctx = makeCtx({
    usr: {
      async shelfList(kind: any) {
        if (kind === "history")
          return {
            json: {
              code: 0,
              data: {
                data_list: [
                  {
                    book_id: bid,
                    book_name: "完整连载书",
                    read_timestamp_ms: nowMs(),
                  },
                ],
              },
            },
            trace: [],
          };
        return {
          json: { code: 0, data: { book_shelf_info_all: shelfPayload } },
          trace: [],
        };
      },
      async marksRemote() {
        return { json: { code: 0, data: {} }, trace: [] };
      },
    },
  });

  const shelf: any = await handleListShelf(
    { view: "shelf", force_refresh: true },
    ctx,
  );
  const shelfItem = shelf.items.find((x: any) => x.book_id === bid)!;
  expect(shelfItem).toMatchObject({ asterisked: true, shelf_tags: ["随读"] });
  expect(shelfItem.serial_count).toBe(42);
  expect(shelfItem.archived_chapters).toBe(1);

  const hist: any = await handleListShelf(
    { view: "history", force_refresh: true },
    ctx,
  );
  const histItem = hist.items.find((x: any) => x.book_id === bid)!;
  expect(histItem).toBeTruthy();
  expect(histItem.archived_chapters).toBe(1);

  // Seed 300 pre-existing in-shelf books.
  const oldIds = Array.from({ length: 300 }, () => bookId());
  const seedStmts: D1PreparedStatement[] = [];
  for (const id of oldIds) {
    seedStmts.push(
      tdb
        .prepare(
          "INSERT OR IGNORE INTO tomato_books (book_id, title, created_at, updated_at) VALUES (?, '旧书架书', 1, 1)",
        )
        .bind(id),
      tdb
        .prepare(
          "INSERT INTO tomato_shelf (book_id, in_shelf, modify_time, synced_at) VALUES (?, 1, 1, 1) ON CONFLICT(book_id) DO UPDATE SET in_shelf=1",
        )
        .bind(id),
    );
  }
  for (let i = 0; i < seedStmts.length; i += 100)
    await tdb.batch(seedStmts.slice(i, i + 100));
  await tdb.prepare("UPDATE tomato_app_state SET shelf_fetched_at = 0").run();

  // New shelf keeps 100 of old, removes 200, adds 150 new -> 500 statements (> 2 chunks).
  const incoming = [
    ...oldIds.slice(0, 100),
    ...Array.from({ length: 150 }, () => bookId()),
  ];
  shelfPayload = incoming.map((id) => ({
    book_id: id,
    group_id: "g",
    group_name: "默认",
    modify_time: nowMs(),
  }));

  let batchCalls = 0;
  const flakyDb = new Proxy(tdb, {
    get(target, prop, receiver) {
      if (prop === "batch")
        return async (stmts: D1PreparedStatement[]) => {
          batchCalls += 1;
          if (batchCalls === 2) throw new Error("simulated mid-sync D1 outage");
          return target.batch(stmts);
        };
      return Reflect.get(target, prop, receiver);
    },
  });
  const failCtx = makeCtx({
    db: flakyDb as unknown as D1Database,
    usr: {
      shelfList: (kind: any) =>
        (ctx.api.usr.shelfList as any)(kind, {}) as Promise<any>,
    },
  });
  const failedSync: any = await handleListShelf(
    { view: "shelf", force_refresh: true, enrich: false },
    failCtx,
  );
  expect(batchCalls).toBeGreaterThanOrEqual(2);
  expect(failedSync.degraded).toBe(true);

  const shelfRows = (
    await tdb
      .prepare("SELECT book_id, in_shelf FROM tomato_shelf")
      .all<{ book_id: string; in_shelf: number }>()
  ).results;
  const inMap = new Map(shelfRows.map((r) => [r.book_id, r.in_shelf]));
  // Zero of the original 300 books were wrongly flipped to in_shelf = 0.
  for (const id of oldIds) expect(inMap.get(id)).toBe(1);

  // Healthy sync afterwards converges correctly.
  await handleListShelf(
    { view: "shelf", force_refresh: true, enrich: false },
    makeCtx({
      usr: {
        shelfList: (kind: any) =>
          (ctx.api.usr.shelfList as any)(kind, {}) as Promise<any>,
      },
    }),
  );
  const afterRows = (
    await tdb
      .prepare("SELECT book_id, in_shelf FROM tomato_shelf")
      .all<{ book_id: string; in_shelf: number }>()
  ).results;
  const afterMap = new Map(afterRows.map((r) => [r.book_id, r.in_shelf]));
  for (const id of oldIds.slice(0, 100)) expect(afterMap.get(id)).toBe(1);
  for (const id of oldIds.slice(100)) expect(afterMap.get(id)).toBe(0);
  for (const id of incoming) expect(afterMap.get(id)).toBe(1);
}, 60_000);

it("P2-3 get_library_status(verify_account=true) reports live upstream provenance", async () => {
  const ctx = makeCtx({
    verifyAccount: async () => ({
      connected: true,
      session_status: "active",
      account_id: "123",
      display_name: "书友",
      last_verified_at: nowMs(),
    }),
  });
  const r: any = await handleGetLibraryStatus({ verify_account: true }, ctx);
  expect(r.source).toBe("upstream");
  expect(r.lane).toBe("user");
  expect(r.freshness.cached).toBe(false);
}, 60_000);

it("manage_library enable_fulltext_index returns real indexed_chapters and remaining message", async () => {
  const bid = bookId();
  const items = tocItems(2);
  await syncDirectoryRows(tdb, bid, items, "toc", nowMs());
  await upsertBooks(
    tdb,
    [
      {
        book_id: bid,
        title: "索引书",
        author: "甲",
        cover_url: "",
        abstract: "",
        category: "",
      },
    ],
    nowMs(),
  );
  // Save both chapters without index so body_indexed_hash starts NULL.
  for (const it of items)
    await saveChapterBody(tdb, store, {
      bookId: bid,
      itemId: it.item_id,
      title: it.title,
      upstreamVersion: "v1",
      sourceRoute: "104",
      parsed: parsedBody("索引正文段落文字内容宁姚练剑。"),
      now: nowMs(),
    });
  await tdb
    .prepare(
      "UPDATE tomato_chapters SET body_indexed_hash = NULL WHERE book_id = ?",
    )
    .bind(bid)
    .run();
  await tdb
    .prepare("UPDATE tomato_books SET fulltext_indexed = 0 WHERE book_id = ?")
    .bind(bid)
    .run();

  const ctx = makeCtx({});
  const r: any = await handleManageLibrary(
    { action: "enable_fulltext_index", book_id: bid },
    ctx,
  );
  expect(r.indexed_chapters).toBe(2);
  const chRows = await tdb
    .prepare(
      "SELECT COUNT(*) AS n FROM tomato_chapters WHERE book_id = ? AND body_indexed_hash IS NOT NULL",
    )
    .bind(bid)
    .first<{ n: number }>();
  expect(chRows?.n).toBe(2);
}, 60_000);

it("P1-1 permanent bad chapters converge to partial after bounded retry passes with cursor reset", async () => {
  const bid = bookId();
  const items = tocItems(4);
  await syncDirectoryRows(tdb, bid, items, "toc", nowMs());
  const badIds = new Set([items[0]!.item_id, items[2]!.item_id]);
  let now = nowMs();

  const manageCtx = makeCtx({ now: () => now });
  await handleManageLibrary(
    {
      action: "start_archive",
      book_id: bid,
      start_order: 0,
      end_order: 4,
      build_fulltext_index: false,
    },
    manageCtx,
  );

  const batchFetch = vi.fn(async (_b: string, ids: string[]) => {
    const out: Record<string, any> = {};
    for (const id of ids) {
      if (badIds.has(id)) continue;
      out[id] = {
        clean: true,
        puaCount: 0,
        title: "章",
        text: `<p idx="0">永久坏章测试中正常章正文内容足够长用于归档保存校验通过。</p>`,
      };
    }
    return {
      topCode: 0,
      httpStatus: 200,
      cleanCount: Object.keys(out).length,
      items: out,
    };
  });
  const deps = {
    db: tdb,
    library: store,
    upstream: { fetchBatch155: batchFetch, directory: vi.fn() },
    sleep: async () => {},
    clock: () => now,
  };

  let prevRetry = 0;
  let sawCursorReset = false;
  let iterations = 0;
  for (; iterations < 60; iterations++) {
    const res = await runArchiveSlice(deps as any, { bookId: bid });
    const job = (await tdb
      .prepare(
        "SELECT status, cursor_order, retry_pass, failed_chapters FROM tomato_archive_jobs WHERE book_id = ?",
      )
      .bind(bid)
      .first<any>())!;
    if (Number(job.retry_pass) > prevRetry) {
      prevRetry = Number(job.retry_pass);
      if (Number(job.cursor_order) === 0) sawCursorReset = true;
    }
    if (job.status === "partial" || job.status === "completed") break;
    now += Math.max(1000, res.nextDelayMs ?? 1000);
  }
  expect(iterations).toBeLessThan(30);
  expect(sawCursorReset).toBe(true);
  const final = (await tdb
    .prepare(
      "SELECT status, failed_chapters, last_error_code FROM tomato_archive_jobs WHERE book_id = ?",
    )
    .bind(bid)
    .first<any>())!;
  expect(final.status).toBe("partial");
  expect(final.failed_chapters).toBe(2);
  expect(final.last_error_code).toBe("PARTIAL_CHAPTERS_MISSING");
  // Remaining 2 good chapters were archived despite the bad ones.
  const arch = await tdb
    .prepare(
      "SELECT COUNT(*) AS n FROM tomato_chapters WHERE book_id = ? AND active_r2_key IS NOT NULL",
    )
    .bind(bid)
    .first<{ n: number }>();
  expect(arch?.n).toBe(2);

  // start_archive resets interval and counters even over paused/partial state; resume resets retry_pass.
  await tdb
    .prepare(
      "UPDATE tomato_archive_jobs SET status = 'paused', start_order = 9, cursor_order = 9 WHERE book_id = ?",
    )
    .bind(bid)
    .run();
  await handleManageLibrary(
    {
      action: "start_archive",
      book_id: bid,
      start_order: 2,
      end_order: 3,
      build_fulltext_index: false,
    },
    manageCtx,
  );
  let j = (await tdb
    .prepare("SELECT * FROM tomato_archive_jobs WHERE book_id = ?")
    .bind(bid)
    .first<any>())!;
  expect(Number(j.start_order)).toBe(2);
  expect(Number(j.end_order)).toBe(3);
  expect(Number(j.cursor_order)).toBe(2);
  expect(Number(j.retry_pass)).toBe(0);
  expect(Number(j.completed_chapters)).toBe(0);
  expect(j.contiguous_item_id).toBe("");

  await tdb
    .prepare(
      "UPDATE tomato_archive_jobs SET status = 'partial', retry_pass = 3, cursor_order = 3, contiguous_item_id = 'stale' WHERE book_id = ?",
    )
    .bind(bid)
    .run();
  await handleManageLibrary(
    { action: "resume_archive", book_id: bid },
    manageCtx,
  );
  j = (await tdb
    .prepare("SELECT * FROM tomato_archive_jobs WHERE book_id = ?")
    .bind(bid)
    .first<any>())!;
  expect(j.status).toBe("queued");
  expect(Number(j.retry_pass)).toBe(0);
  expect(Number(j.cursor_order)).toBe(2);
  expect(j.contiguous_item_id).toBe("");
}, 60_000);

it("P1-1 single-chapter fallback via readChapter recovers a chapter missing from batch155", async () => {
  const bid = bookId();
  const items = tocItems(2);
  await syncDirectoryRows(tdb, bid, items, "toc", nowMs());
  await tdb
    .prepare(
      "INSERT INTO tomato_archive_jobs (book_id, status, start_order, end_order, cursor_order, batches_per_slice, next_run_at, created_at, updated_at) VALUES (?, 'queued', 0, 2, 0, 4, 0, ?, ?)",
    )
    .bind(bid, nowMs(), nowMs())
    .run();
  let now = nowMs();
  const readChapter = vi.fn(async () => ({
    parsed: parseChapterHtml(
      '<p idx="0">单章兜底通道读到的完整正文段落内容足够长可通过校验。</p>',
    ),
    upstreamVersion: "v1",
  }));
  const deps = {
    db: tdb,
    library: store,
    upstream: {
      directory: vi.fn(async () => ({ items: [], tocMd5: "" })),
      fetchBatch155: vi.fn(async () => ({
        topCode: 0,
        httpStatus: 200,
        cleanCount: 0,
        items: {},
      })),
      readChapter,
    },
    sleep: async () => {},
    clock: () => now,
  };
  for (let i = 0; i < 15; i++) {
    const r = await runArchiveSlice(deps as any, { bookId: bid });
    if (r.jobStatus === "completed") break;
    now += Math.max(1000, r.nextDelayMs ?? 1000);
  }
  const j = await tdb
    .prepare("SELECT status FROM tomato_archive_jobs WHERE book_id = ?")
    .bind(bid)
    .first<{ status: string }>();
  expect(j?.status).toBe("completed");
  expect(readChapter).toHaveBeenCalled();
}, 60_000);

it("P2-5 archive slice with finished job and no queued work returns null nextDelayMs", async () => {
  await tdb
    .prepare(
      "UPDATE tomato_archive_jobs SET status = 'cancelled' WHERE status IN ('queued','running','cooldown')",
    )
    .run();
  const bid = bookId();
  const items = tocItems(1);
  await syncDirectoryRows(tdb, bid, items, "toc", nowMs());
  let now = nowMs();
  await tdb
    .prepare(
      "INSERT INTO tomato_archive_jobs (book_id, status, start_order, end_order, cursor_order, batches_per_slice, next_run_at, created_at, updated_at) VALUES (?, 'queued', 0, 1, 0, 4, 0, ?, ?)",
    )
    .bind(bid, now, now)
    .run();
  const r = await runArchiveSlice(
    {
      db: tdb,
      library: store,
      upstream: {
        directory: vi.fn(async () => ({ items: [], tocMd5: "" })),
        fetchBatch155: vi.fn(async () => ({
          topCode: 0,
          httpStatus: 200,
          cleanCount: 1,
          items: {
            [items[0]!.item_id]: {
              clean: true,
              puaCount: 0,
              title: items[0]!.title,
              text: '<p idx="0">最后一章正文内容足够长用于完成状态收尾验证测试。</p>',
            },
          },
        })),
      },
      sleep: async () => {},
      clock: () => now,
    },
    { bookId: bid },
  );
  expect(r.jobStatus).toBe("completed");
  expect(r.nextDelayMs).toBeNull();
}, 60_000);

it("P1-2 saveChapterBody contentHash ignores fetched_at and source_route so versions dedupe", async () => {
  const bid = bookId();
  const itemId = nextId();
  const parsed = parseChapterHtml(
    '<p idx="0">完全相同的一段正文内容在不同时间不同通道重复抓取。</p>',
  );
  const s1 = await saveChapterBody(tdb, store, {
    bookId: bid,
    itemId,
    title: "固定章节标题",
    upstreamVersion: "v1",
    sourceRoute: "104",
    parsed,
    now: nowMs(),
  });
  const tLater = nowMs() + 86_400_000;
  const s2 = await saveChapterBody(tdb, store, {
    bookId: bid,
    itemId,
    title: "固定章节标题",
    upstreamVersion: "v1",
    sourceRoute: "154",
    parsed,
    now: tLater,
  });
  expect(s1.contentHash).toBe(s2.contentHash);
  expect(s1.r2Key).toBe(s2.r2Key);

  const keys = (await store.list(`tomato/chapters/${bid}/`)).keys;
  expect(keys.length).toBe(1);
  const versions = await tdb
    .prepare(
      "SELECT COUNT(*) AS n, MAX(fetched_at) AS last_at FROM tomato_chapter_versions WHERE item_id = ?",
    )
    .bind(itemId)
    .first<{ n: number; last_at: number }>();
  expect(versions?.n).toBe(1);

  // Envelope still records the first immutable body, metadata row tracks latest fetch.
  const stored = await readStoredChapter(store, s1.r2Key);
  expect(stored?.paragraphs[0]?.text).toContain("完全相同");
}, 60_000);

it("P1-8 search_library candidate cap terminates pagination and P2-4 para_index + NFKC matching", async () => {
  const prefix = "玄霆宝鉴";
  const cards = Array.from({ length: 40 }, (_, i) => ({
    book_id: bookId(),
    title: `${prefix}卷第${String(i).padStart(2, "0")}册`,
    author: "甲",
    cover_url: "",
    abstract: "",
    category: "",
  }));
  await upsertBooks(tdb, cards, nowMs());

  let pages = 0;
  let cursorOffset = 0;
  const seen = new Set<string>();
  while (pages < 10) {
    const r = await searchLibraryIndex({
      db: tdb,
      library: store,
      query: prefix,
      scope: "books",
      offset: cursorOffset,
      limit: 10,
      now: nowMs(),
    });
    pages++;
    for (const it of r.items) seen.add(it.book_id);
    if (!r.has_more) {
      expect(r.next_offset).toBeNull();
      break;
    }
    expect(r.next_offset).not.toBeNull();
    cursorOffset = r.next_offset!;
  }
  expect(pages).toBeLessThanOrEqual(5);
  expect(seen.size).toBe(32);

  const beyond = await searchLibraryIndex({
    db: tdb,
    library: store,
    query: prefix,
    scope: "books",
    offset: 32,
    limit: 10,
    now: nowMs(),
  });
  expect(beyond.items).toEqual([]);
  expect(beyond.has_more).toBe(false);
  expect(beyond.next_offset).toBeNull();
  expect(beyond.degraded).toBe(true);
  expect(beyond.message).toBeTruthy();

  // Marks hits include para_index.
  const markBook = bookId();
  const markCtx = makeCtx({});
  await handlePutMark(
    {
      action: "upsert",
      kind: "note",
      book_id: markBook,
      item_id: nextId(),
      para_index: 17,
      note_text: "霜天雁影专属暗号批注",
    },
    markCtx,
  );
  const markHits = await searchLibraryIndex({
    db: tdb,
    library: store,
    query: "霜天雁影",
    scope: "marks",
    book_id: markBook,
    offset: 0,
    limit: 10,
    now: nowMs(),
  });
  expect(markHits.items[0]?.para_index).toBe(17);

  // NFKC fullwidth ASCII + multi-word single-Han fallback in body scope.
  const bodyBook = bookId();
  const itemId = nextId();
  await saveChapterBody(tdb, store, {
    bookId: bodyBook,
    itemId,
    title: "正文测试",
    upstreamVersion: "v1",
    sourceRoute: "104",
    parsed: parseChapterHtml(
      '<p idx="3">编号ＡＢＣ９９９已核验。</p><p idx="5">林深之处月色如水。</p><p idx="8">剑光一闪而过。</p>',
    ),
    forceIndex: true,
    now: nowMs(),
  });
  await tdb
    .prepare("UPDATE tomato_books SET fulltext_indexed = 1 WHERE book_id = ?")
    .bind(bodyBook)
    .run();

  const nfkcHits = await searchLibraryIndex({
    db: tdb,
    library: store,
    query: "abc999",
    scope: "bodies",
    book_id: bodyBook,
    offset: 0,
    limit: 10,
    now: nowMs(),
  });
  expect(nfkcHits.items.length).toBe(1);
  expect(nfkcHits.items[0]?.para_index).toBe(3);

  const multiHan = await searchLibraryIndex({
    db: tdb,
    library: store,
    query: "林 剑",
    scope: "bodies",
    book_id: bodyBook,
    offset: 0,
    limit: 10,
    now: nowMs(),
  });
  expect(multiHan.items.length).toBe(1);
}, 60_000);

it("P2-1 weekly restore rebuilds book, chapter title, and mark FTS indexes", async () => {
  const bid = bookId();
  const titleMarker = "霁月孤舟";
  await upsertBooks(
    tdb,
    [
      {
        book_id: bid,
        title: `${titleMarker}录`,
        author: "江上客",
        cover_url: "",
        abstract: "简介无关",
        category: "",
      },
    ],
    nowMs(),
  );
  const items = tocItems(1);
  items[0]!.title = `${titleMarker}第一回`;
  await syncDirectoryRows(tdb, bid, items, "toc", nowMs());
  const ctx = makeCtx({});
  await handlePutMark(
    {
      action: "upsert",
      kind: "note",
      book_id: bid,
      item_id: items[0]!.item_id,
      para_index: 1,
      note_text: `${titleMarker}绝版批注`,
    },
    ctx,
  );
  const weekNow = Date.UTC(2027, 7, 9, 12, 0, 0);
  const { week } = await exportWeeklySnapshot(tdb, store, weekNow);

  // Empty all three metadata FTS tables by rowid to simulate fresh restore targets.
  for (const [tbl, sql] of [
    ["book", "SELECT id FROM tomato_books"],
    ["title", "SELECT id FROM tomato_chapters"],
    ["mark", "SELECT seq AS id FROM tomato_marks"],
  ] as const) {
    const rows = (await tdb.prepare(sql).all<{ id: number }>()).results;
    for (let i = 0; i < rows.length; i += 40)
      await tdb.batch(
        rows
          .slice(i, i + 40)
          .map((r) =>
            tdb
              .prepare(
                `DELETE FROM ${tbl === "book" ? "tomato_book_fts" : tbl === "title" ? "tomato_chapter_title_fts" : "tomato_mark_fts"} WHERE rowid = ?`,
              )
              .bind(r.id),
          ),
      );
  }
  const countMatch = async (tbl: string, term: string) =>
    (
      await tdb
        .prepare(
          `SELECT COUNT(*) AS n FROM ${tbl === "book" ? "tomato_book_fts" : tbl === "title" ? "tomato_chapter_title_fts" : "tomato_mark_fts"} WHERE ${tbl === "book" ? "tomato_book_fts" : tbl === "title" ? "tomato_chapter_title_fts" : "tomato_mark_fts"} MATCH ?`,
        )
        .bind(buildFtsQuery(term).match ?? "")
        .first<{ n: number }>()
    )?.n ?? 0;
  expect(await countMatch("book", "霁月孤舟")).toBe(0);

  await restoreWeeklySnapshot(tdb, store, week);
  expect(await countMatch("book", "霁月孤舟")).toBeGreaterThanOrEqual(1);
  expect(await countMatch("title", "霁月孤舟")).toBeGreaterThanOrEqual(1);
  expect(await countMatch("mark", "霁月孤舟")).toBeGreaterThanOrEqual(1);
  void handleSearchLibrary;
}, 60_000);

it("list_marks(view=items) F5 cache is isolated per book and account, so a second book still syncs remotely", async () => {
  const bookA = bookId();
  const bookB = bookId();
  const itemA = nextId();
  const itemB = nextId();
  let now = nowMs();
  const calls: Array<{ kind: string; book_id?: string }> = [];
  const marksRemote = vi.fn(async (kind: string, opts: any) => {
    calls.push({ kind, book_id: opts?.book_id });
    const isA = opts?.book_id === bookA;
    return {
      json: {
        code: 0,
        data: {
          bookmark_data: [
            {
              bookmark_id: "18859000" + String(opts?.book_id).slice(-9),
              book_id: opts?.book_id,
              item_id: isA ? itemA : itemB,
              para_content: isA
                ? "A书专属远端划线段落内容甲"
                : "B书专属远端划线段落内容乙",
              bookmark_form_type: 2,
              para_index: isA ? 3 : 8,
            },
          ],
          has_more: false,
        },
      },
      trace: ["API-145:0"],
    };
  });
  const ctx = makeCtx({ now: () => now, usr: { marksRemote } });
  const countApiCalls = (bid: string) =>
    calls.filter((c) => c.kind === "items" && c.book_id === bid).length;

  const firstA: any = await handleListMarks(
    { view: "items", origin: "remote", kind: "all", book_id: bookA },
    ctx,
  );
  expect(firstA.items?.[0]?.quote_text).toContain("A书专属");
  expect(countApiCalls(bookA)).toBe(1);

  now += 30_000; // 30s later, still inside 10-minute F5 window
  const secondA: any = await handleListMarks(
    { view: "items", origin: "remote", kind: "all", book_id: bookA },
    ctx,
  );
  expect(secondA.items?.[0]?.quote_text).toContain("A书专属");
  expect(countApiCalls(bookA)).toBe(1); // F5 snapshot hit, no upstream call

  // Never-synced book B must NOT inherit A's freshness.
  const firstB: any = await handleListMarks(
    { view: "items", origin: "remote", kind: "all", book_id: bookB },
    ctx,
  );
  expect(countApiCalls(bookB)).toBe(1);
  expect(firstB.items?.[0]?.book_id).toBe(bookB);
  expect(firstB.items?.[0]?.quote_text).toContain("B书专属");
  expect(countApiCalls(bookA)).toBe(1);
}, 60_000);
