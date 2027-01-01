import { executeTomatoTool } from "../../servers/tomato-novel/tools/handlers";
import { readFileSync, writeFileSync } from "node:fs";
import { migrate } from "../migrations";
import { it, expect, vi, beforeAll, afterAll, beforeEach } from "vitest";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { compatibility } from "./harness";
import { parseChapterHtml } from "../../servers/tomato-novel/protocol/device";
import {
  saveChapterBody,
  upsertBooks,
} from "../../servers/tomato-novel/storage/library-store";
import { handleGetProgress } from "../../servers/tomato-novel/tools/user/progress";
import { handleGetBook } from "../../servers/tomato-novel/tools/public/book-chapter";
import {
  handleListMarks,
  remoteMarkLocalId,
} from "../../servers/tomato-novel/tools/user/marks-messages";
import {
  handleListShelf,
  handleUpdateShelf,
} from "../../servers/tomato-novel/tools/user/shelf";
import { handlePostCommunity } from "../../servers/tomato-novel/tools/user/community-write";
import { handleListCommunity } from "../../servers/tomato-novel/tools/public/community-read";
import { handlePutMark } from "../../servers/tomato-novel/tools/local-handlers";
import { tools as tomatoTools } from "../../servers/tomato-novel/tools";
import type { ToolArgs, ToolInput } from "../../servers/tomato-novel/tools";
import {
  TomatoError,
  TomatoInputError,
} from "../../servers/tomato-novel/errors";
import type {
  LibraryBlobStore,
  TomatoToolContext,
} from "../../servers/tomato-novel/ports";

let mf: Miniflare;
let tdb: D1Database;
let store: LibraryBlobStore;
const r2Mem = new Map<string, Uint8Array>();

let seq = 500;
function nextBookId(): string {
  seq += 1;
  return String(7433000000000000000n + BigInt(seq));
}
function nextItemId(): string {
  seq += 100;
  return String(7433000000000000000n + BigInt(seq));
}

let nowCounter = Date.UTC(2027, 1, 1, 0, 0, 0);
const now = () => nowCounter;

async function checkOutput(toolName: string, out: any) {
  const { _trace, ...data } = out;
  const def = tomatoTools.find((t) => t.name === toolName)!;
  def.output.parse(data);
}

function makeCtx(opts: {
  pub?: Record<string, unknown>;
  usr?: Record<string, unknown>;
}): TomatoToolContext {
  return {
    db: tdb,
    library: store,
    api: { pub: opts.pub ?? {}, usr: opts.usr ?? {} } as any,
    signal: AbortSignal.timeout(30_000),
    now,
    wakeArchive: async () => {},
  };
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
      d1Databases: ["TOMATO_DB"],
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
      "UPDATE tomato_app_state SET shelf_fetched_at = 0, progress_fetched_at = 0, marks_fetched_at = 0 WHERE id = 1",
    )
    .run();
});

afterAll(async () => {
  await mf?.dispose();
});

it("pages overlong profile responses, sorts across pages and reports incomplete rankings", async () => {
  const profile = vi.fn(
    async ({ tab, cursor }: { tab?: number; cursor: string }) => ({
      tabs: [{ name: "讨论", tab_type: 17, sub_tabs: [] }],
      trace: [],
      items: !tab
        ? []
        : (cursor ? [9] : [1, 3]).map((n) => ({
            id: String(n),
            data_type: 4,
            text: "",
            digg_count: n,
          })),
      scanned: cursor ? 1 : 2,
      more: !cursor,
      cursor: "next",
    }),
  );
  const ctx = makeCtx({ pub: { userProfile: profile } });
  const def = tomatoTools.find((t) => t.name === "list_user_profile")!;
  const call = async (args: object) =>
    def.output.parse(
      (
        await executeTomatoTool(
          "list_user_profile",
          def.inputSchemaObj.parse({ user_id: "88", limit: 1, ...args }),
          ctx,
        )
      ).data,
    );
  expect(await call({ view: "most_liked", max_pages: 1 })).toMatchObject({
    complete: false,
    items: [{ digg_count: 3 }],
  });
  expect(await call({ view: "most_liked" })).toMatchObject({
    complete: true,
    items: [{ digg_count: 9 }],
    scanned: 3,
  });
  const a = { view: "items", tab_type: 17 };
  const page = await call(a);
  expect(await call({ ...a, cursor: page.next_cursor })).toMatchObject({
    items: [{ id: "3" }],
  });
  await expect(
    call({ ...a, tab_type: 18, cursor: page.next_cursor }),
  ).rejects.toThrow();
});
it("returns every topic comment across 5+5+5+1 and projects only public collection previews", async () => {
  const items = Array.from({ length: 16 }, (_, i) => ({
    id: String(i),
    text: "话题帖",
    data_type: 4,
  }));
  const ctx = makeCtx({
    pub: {
      userProfile: async () => ({ items, scanned: 16, more: false, trace: [] }),
      publicShelf: async () => ({
        data: {
          total: 11,
          has_more: false,
          bookshelf_tab: [{ tab_name: "历史", count: 11 }],
          items: [
            { relative_type: 1, book: { book_id: "123", book_name: "甲" } },
            {
              relative_type: 7,
              booklist: {
                base_info: {
                  group_id: "1234567890123456789",
                  group_name: "自建",
                },
                bookinfos: [
                  { book_id: "124", book_name: "乙", thumb_url: "hidden" },
                ],
              },
            },
          ],
        },
        trace: [],
      }),
    },
  });
  const def = tomatoTools.find((t) => t.name === "list_user_profile")!;
  const call = async (args: object) =>
    def.output.parse(
      (
        await executeTomatoTool(
          "list_user_profile",
          def.inputSchemaObj.parse({ user_id: "2_123", limit: 5, ...args }),
          ctx,
        )
      ).data,
    );
  let cursor: string | null = null;
  const ids = [];
  for (const n of [5, 5, 5, 1]) {
    const p = await call({
      view: "items",
      tab_type: 3,
      sub_tab_type: 111,
      cursor: cursor ?? undefined,
    });
    expect(p.items).toHaveLength(n);
    ids.push(...p.items.map((x) => x.id));
    cursor = p.next_cursor;
  }
  expect(cursor).toBeNull();
  expect(ids).toEqual(items.map((x) => x.id));
  const shelf = await call({ view: "shelf" });
  expect(shelf).toMatchObject({
    complete: true,
    next_offset: null,
    total: 11,
    categories: [{ tab_name: "历史", count: 11 }],
    shelf: [
      { books: [{ title: "甲" }] },
      { group_id: "1234567890123456789", books: [{ title: "乙" }] },
    ],
  });
  expect(JSON.stringify(shelf)).not.toContain("hidden");
});
it("downgrades paragraph sentinel in synced and live views and distinguishes missing words from zero", async () => {
  const book_id = nextBookId(),
    item_id = nextItemId();
  const ctx = makeCtx({
    usr: {
      progressList: async () => ({
        list: [
          {
            book_id,
            item_id,
            real_chapter_order: 1,
            paragraph_id: "10000",
            paragraph_offset: 6,
            read_timestamp_ms: now(),
          },
        ],
        trace: [],
      }),
      readStatDetail: async (id: string) => ({
        data:
          id === "1" ? { word_num: 0, total_read_time: 90 } : { read_day: 1 },
        trace: [],
      }),
    },
  });
  for (const args of [
    { view: "all", force_refresh: true },
    { view: "books", book_ids: [book_id] },
  ] as const) {
    const result = await handleGetProgress(
      args.view === "all" ? args : { view: "books", book_ids: [book_id] },
      ctx,
    );
    await checkOutput("get_progress", result);
    expect("items" in result && result.items).toContainEqual(
      expect.objectContaining({
        book_id,
        precision: "chapter",
        paragraph_id: 10000,
        paragraph_offset: 0,
      }),
    );
  }
  await tdb
    .prepare(
      "UPDATE tomato_progress SET paragraph_id='42',paragraph_offset=3 WHERE book_id=?",
    )
    .bind(book_id)
    .run();
  const merged = await handleGetProgress(
    { view: "all", force_refresh: true },
    ctx,
  );
  expect("items" in merged && merged.items).toContainEqual(
    expect.objectContaining({
      book_id,
      precision: "paragraph",
      paragraph_id: 42,
      paragraph_offset: 3,
    }),
  );
  for (const id of ["1", "2"]) {
    const stat = await handleGetProgress(
      { view: "read_stat_detail", book_id: id },
      ctx,
    );
    expect(stat).toMatchObject({
      read_stat_detail:
        id === "1"
          ? { word_num: 0, total_read_time: 90 }
          : { word_num: undefined },
    });
  }
});
it("reads past a thousand history entries without skipping the last page", async () => {
  const shelfList = vi.fn(
    async (_: string, { offset }: { offset: number }) => ({
      json: {
        code: 0,
        data: {
          data_list: Array.from(
            { length: offset === 1000 ? 1 : 100 },
            (_, i) => ({ book_id: String(2000 + offset + i) }),
          ),
          has_more: offset < 1000,
          next_offset: offset + 100,
        },
      },
      trace: [],
    }),
  );
  const out = await handleListShelf(
    { view: "history", force_refresh: true, offset: 1000, limit: 10 },
    makeCtx({ usr: { shelfList } }),
  );
  expect(out).toMatchObject({
    total: 1001,
    has_more: false,
    items: [{ book_id: "3000" }],
  });
  expect(shelfList).toHaveBeenCalledTimes(11);
});
it("selects only the requested shelf and community fields", async () => {
  const pubData: Record<string, object> = {
    topic: { data: { topic_id: "9", pure_content: "寄语", title: "标题" } },
    topic_comments: {
      data: {
        comment: [
          {
            comment_id: "3",
            text: "好",
            comment_type: -514,
            has_author_digg: true,
            disagree_count: 2,
          },
        ],
        has_more: true,
        next_offset: 4,
      },
    },
    praise_status: { enable_praise: false, praise_total_num: 8 },
    praise_list: {
      data: {
        praise_total_num: 8,
        praise_list: [
          {
            User: { user_name: "甲" },
            create_time: 2,
            gift_text: "hidden",
            product_name: "hidden",
          },
        ],
      },
    },
    para_counts: {
      data: {
        data: {
          "3": { count: 4, user_count: 2, is_author_comment: false, hot: "1" },
        },
      },
    },
  };
  const shelfData: Record<string, object> = {
    topping: { data_version: 0 },
    tabs: { tab_list: [{ tab_name: "", name: "书架", tab_type: 7 }] },
    subscriptions: {
      subscribe_items: [{ book_info: { book_id: "11", book_name: "上新" } }],
      has_more: true,
      next_offset: 15,
    },
    panel_info: [
      {
        book_id: "7422707296066604094",
        book_type: 0,
        add_book_time: 0,
        listening_and_reading_time: 0,
      },
    ],
  };
  const ctx = makeCtx({
    pub: {
      communityRead: async (kind: string) => ({
        json: { code: 0, ...pubData[kind] },
        trace: [],
      }),
    },
    usr: {
      shelfList: async (kind: string) => ({
        json: { code: 0, data: shelfData[kind] },
        trace: [],
      }),
    },
  });
  for (const [kind, expected] of [
    ["topic", { topic: { text: "寄语" } }],
    [
      "topic_comments",
      {
        next_offset: 4,
        comments: [
          { comment_type: -514, has_author_digg: true, disagree_count: 2 },
        ],
      },
    ],
    ["praise_status", { praise: { enabled: false, total: 8 } }],
    ["praise_list", { praise: { entries: [{ name: "甲" }] } }],
    [
      "para_counts",
      { para_counts: [{ user_count: 2, hot: "1", is_author_comment: false }] },
    ],
  ] as const) {
    const result = await handleListCommunity(
      {
        kind,
        book_id: "8",
        topic_id: "9",
        item_id: "22",
        item_version: "1",
        force_refresh: true,
      },
      ctx,
    );
    await checkOutput("list_community", result);
    expect(result).toMatchObject(expected);
    expect(JSON.stringify(result)).not.toContain("hidden");
  }
  for (const [view, expected] of [
    ["topping", { entries: [] }],
    ["tabs", { entries: [{ title: "书架" }] }],
    ["subscriptions", { entries: [{ book_id: "11" }], next_offset: 15 }],
    [
      "panel_info",
      { entries: [{ book_id: "7422707296066604094" }], returned: 1 },
    ],
  ] as const) {
    const result = await handleListShelf(
      {
        view,
        ...(view === "panel_info" ? { book_ids: ["7422707296066604094"] } : {}),
      },
      ctx,
    );
    await checkOutput("list_shelf", result);
    expect(result).toMatchObject(expected);
  }
  shelfData.subscriptions = {
    subscribe_items: [],
    next_offset: 0,
    has_more: false,
    online_total_count: 0,
    offline_total_count: 0,
    session_id: "hidden",
  };
  const empty = await handleListShelf(
    { view: "subscriptions", tab_type: 8 },
    ctx,
  );
  await checkOutput("list_shelf", empty);
  expect(empty).toMatchObject({
    entries: [],
    returned: 0,
    has_more: false,
    next_offset: null,
  });
  expect(JSON.stringify(empty)).not.toContain("hidden");
  shelfData.subscriptions = { has_more: false };
  await expect(
    handleListShelf({ view: "subscriptions" }, ctx),
  ).rejects.toMatchObject({ code: "REQUEST_FAILED" });
  shelfData.panel_info = {};
  await expect(
    handleListShelf({ view: "panel_info", book_ids: ["12"] }, ctx),
  ).rejects.toMatchObject({ code: "REQUEST_FAILED" });
});
it("keeps all rotating prompts and maps grouped characters and short story previews", async () => {
  const ctx = makeCtx({
    pub: {
      search: async (mode: string) => ({
        json:
          mode === "cue"
            ? {
                code: 0,
                data: { text: "甲" },
                data_v1: [{ text: "甲" }, { text: "乙" }],
              }
            : {
                code: 0,
                data: {
                  character_groups: [
                    {
                      book_id: "9",
                      book_name: "书名",
                      characters: [{ high_light: { text: "角色名" } }],
                    },
                  ],
                },
              },
        trace: [],
      }),
      discover: async () => ({
        json: {
          code: 0,
          data: {
            cell_view: {
              cell_data: [
                {
                  mixed_data: {
                    post_data: {
                      post_id: "9",
                      user_info: { user_name: "作者" },
                      content: "摘录",
                    },
                  },
                },
              ],
            },
          },
        },
        trace: [],
      }),
    },
  });
  for (const [name, args, expected] of [
    [
      "search_books",
      { mode: "cue" },
      { cues: [{ text: "甲" }, { text: "乙" }] },
    ],
    [
      "search_books",
      { mode: "character", query: "角色" },
      { characters: [{ book_id: "9", name: "角色名" }] },
    ],
    [
      "discover_catalog",
      { mode: "short_stories" },
      { short_stories: [{ author: "作者", excerpt: "摘录" }] },
    ],
  ] as const) {
    const def = tomatoTools.find((t) => t.name === name)!;
    const result = await executeTomatoTool(
      name,
      def.inputSchemaObj.parse({ ...args, force_refresh: true }) as ToolArgs<
        typeof name
      >,
      ctx,
    );
    expect(def.output.parse(result.data)).toMatchObject(expected);
  }
});
it("returns real-time progress units, single book statistics and folder pages", async () => {
  const ctx = makeCtx({
    usr: {
      progressList: async () => ({
        list: [
          {
            book_id: "1",
            item_id: "2",
            progress_rate: "0.3",
            item_progress_rate: "88.5",
          },
        ],
        trace: [],
      }),
      readStatDetail: async () => ({
        data: { read_day: 4, word_num: 123 },
        trace: [],
      }),
      shelfFolders: async (_: number, id?: string) => ({
        data: id ? { book_list: [{ book_id: "1" }] } : { folder_count: 0 },
        trace: [],
      }),
    },
  });
  const batch = await handleGetProgress({ book_ids: ["1", "3"] }, ctx);
  await checkOutput("get_progress", batch);
  expect(batch).toMatchObject({
    items: [{ progress_rate: 0.3, item_progress_rate: 88.5 }],
  });
  const stat = await handleGetProgress(
    { view: "read_stat_detail", book_id: "1" },
    ctx,
  );
  await checkOutput("get_progress", stat);
  expect(stat).toMatchObject({
    read_stat_detail: { read_day: 4, word_num: 123 },
  });
  const folders = await handleListShelf({ view: "folders" }, ctx);
  await checkOutput("list_shelf", folders);
  expect(folders).toMatchObject({ folders: [], total: 0 });
  const detail = await handleListShelf(
    { view: "folder_detail", folder_id: "4" },
    ctx,
  );
  await checkOutput("list_shelf", detail);
  expect(detail).toMatchObject({ folder_books: [{ book_id: "1" }] });
});
it("get_progress(view=book) backfills via progressList('books') and maps paragraph vs chapter precision", async () => {
  const bookId = nextBookId();
  const itemId = nextItemId();
  const ts = now() - 40 * 86400 * 1000;
  const progressList = vi.fn(async (kind: string): Promise<any> => {
    if (kind === "all") return { list: [], json: {}, trace: ["API-137:0"] };
    return {
      list: [
        {
          book_id: bookId,
          item_id: itemId,
          book_name: "旧书书名",
          title: "第8章 旧港灯影",
          real_chapter_order: "8",
          paragraph_id: "42",
          paragraph_offset: "7",
          progress_rate: "0.1234",
          item_progress_rate: "88.5",
          read_timestamp_ms: String(ts),
        },
      ],
      json: {},
      trace: ["API-164:0"],
    };
  });
  const ctx = makeCtx({ usr: { progressList } });
  const out: any = await handleGetProgress(
    { view: "book", book_id: bookId, force_refresh: true },
    ctx,
  );
  await checkOutput("get_progress", out);
  expect(out.items).toHaveLength(1);
  expect(out.items[0]).toMatchObject({
    book_id: bookId,
    item_id: itemId,
    paragraph_id: 42,
    precision: "paragraph",
    paragraph_offset: 7,
    chapter_order: 8,
    chapter_title: "第8章 旧港灯影",
  });
  expect(out.items[0]!.progress_rate).toBeCloseTo(0.1234, 4);
  // Book title comes from book_name, not chapter title.
  expect(out.items[0]!.title).toBe("旧书书名");

  // Chapter-level record without paragraph_id, chapter_order looked up from tomato_chapters.
  const book2 = nextBookId();
  const item2 = nextItemId();
  await tdb.batch([
    tdb
      .prepare(
        "INSERT INTO tomato_books (book_id, title, created_at, updated_at) VALUES (?, '书2', 1, 1)",
      )
      .bind(book2),
    tdb
      .prepare(
        "INSERT INTO tomato_chapters (book_id, item_id, chapter_order, title, updated_at) VALUES (?, ?, 33, '本地第33章', 1)",
      )
      .bind(book2, item2),
  ]);
  progressList.mockImplementation(async (kind: string) =>
    kind === "all"
      ? { list: [], json: {}, trace: [] }
      : {
          list: [
            {
              book_id: book2,
              item_id: item2,
              book_name: "书2",
              progress_rate: "0.5",
              read_timestamp_ms: String(now()),
            },
          ],
          json: {},
          trace: [],
        },
  );
  const out2: any = await handleGetProgress(
    { view: "book", book_id: book2, force_refresh: true },
    ctx,
  );
  await checkOutput("get_progress", out2);
  expect(out2.items[0]).toMatchObject({
    paragraph_id: null,
    precision: "chapter",
    paragraph_offset: 0,
    chapter_order: 33,
    chapter_title: "本地第33章",
  });
});

it("tomato_progress UPSERT protects paragraph_id and newer timestamps from regression", async () => {
  const bookId = nextBookId();
  const itemNew = nextItemId();
  const itemOld = nextItemId();
  const tNew = now() - 10_000;
  const tOld = tNew - 86_400_000;
  await tdb.batch([
    tdb
      .prepare(
        "INSERT INTO tomato_books (book_id, title, created_at, updated_at) VALUES (?, '防退化书', 1, 1)",
      )
      .bind(bookId),
    tdb
      .prepare(
        `INSERT INTO tomato_progress (book_id, item_id, chapter_order, chapter_title, paragraph_id, paragraph_offset, progress_rate, read_timestamp_ms, source, synced_at)
         VALUES (?, ?, 50, '新章', '99', 11, 0.5, ?, 'upstream', ?)`,
      )
      .bind(bookId, itemNew, tNew, tNew),
  ]);

  let remoteRec: any = {
    book_id: bookId,
    item_id: itemOld,
    paragraph_id: "3",
    progress_rate: "0.1",
    read_timestamp_ms: String(tOld),
  };
  const ctx = makeCtx({
    usr: {
      progressList: async (kind: string) =>
        kind === "all"
          ? { list: [], json: {}, trace: [] }
          : { list: [remoteRec], json: {}, trace: [] },
    },
  });

  // Older record must not overwrite newer row at all.
  const r1: any = await handleGetProgress(
    { view: "book", book_id: bookId, force_refresh: true },
    ctx,
  );
  expect(r1.items[0]).toMatchObject({
    item_id: itemNew,
    paragraph_id: 99,
    paragraph_offset: 11,
  });

  // Newer timestamp without paragraph_id updates item_id but preserves known paragraph_id/offset.
  remoteRec = {
    book_id: bookId,
    item_id: itemNew,
    progress_rate: "0.55",
    read_timestamp_ms: String(tNew + 5_000),
  };
  const r2: any = await handleGetProgress(
    { view: "book", book_id: bookId, force_refresh: true },
    ctx,
  );
  await checkOutput("get_progress", r2);
  expect(r2.items[0]).toMatchObject({
    paragraph_id: 99,
    paragraph_offset: 11,
    precision: "paragraph",
    read_timestamp_ms: tNew + 5_000,
  });
});

it("list_marks parses remote notes and reconciles ghosts on complete lists (including empty) without touching local marks", async () => {
  const bookId = nextBookId();
  const bmNote = "1885918940728344";
  const bmGhost = "1885918940744712";
  const noteId = remoteMarkLocalId(bookId, bmNote);
  const ghostId = remoteMarkLocalId(bookId, bmGhost);

  let remoteRows: any[] = [
    {
      bookmark_id: bmNote,
      modify_time: 1798171210000,
      book_id: bookId,
      item_id: "9001",
      bookmark_form_type: 3,
      para_content: "原文选段",
      notes: "云端想法正文",
      line_pos: { start_para_index: 14 },
    },
    {
      bookmark_id: bmGhost,
      book_id: bookId,
      item_id: "9002",
      bookmark_form_type: 1,
      para_content: "书签锚点原文",
      line_pos: { start_para_index: 3 },
    },
  ];
  const ctx = makeCtx({
    usr: {
      marksRemote: async () => ({
        json: {
          code: 0,
          data: {
            bookmark_data: remoteRows,
            has_more: false,
            next_offset: remoteRows.length,
          },
        },
        trace: ["API-145:0"],
      }),
    },
  });

  const r1: any = await handleListMarks(
    { view: "items", origin: "remote", book_id: bookId, force_refresh: true },
    ctx,
  );
  await checkOutput("list_marks", r1);
  const noteItem = r1.items.find((x: any) => x.id === noteId);
  expect(noteItem).toMatchObject({
    updated_at: new Date(1798171210000).toISOString(),
    created_at: new Date(1798171210000).toISOString(),
    origin: "remote",
    kind: "note",
    note_text: "云端想法正文",
    quote_text: "原文选段",
    para_index: 14,
  });

  // Seed a local private mark on the same book (must never be touched by reconcile).
  await ctx.db
    .prepare(
      `INSERT INTO tomato_marks (id, origin, kind, book_id, item_id, para_index, quote_text, note_text, tags_json, created_at, updated_at, deleted_at)
       VALUES ('l:private1', 'local', 'note', ?, '9001', 2, '', '私有笔记保留', '[]', 1, 1, NULL)`,
    )
    .bind(bookId)
    .run();

  // Ghost removed upstream -> reconcile soft-deletes mirror row and cleans FTS.
  remoteRows = [remoteRows[0]];
  delete remoteRows[0].modify_time;
  const r2: any = await handleListMarks(
    { view: "items", origin: "remote", book_id: bookId, force_refresh: true },
    ctx,
  );
  expect(r2.items.map((x: any) => x.id)).toEqual([noteId]);
  expect(r2.items[0].updated_at).toBe(noteItem.updated_at);
  const ghostDb = await tdb
    .prepare("SELECT seq, deleted_at FROM tomato_marks WHERE id = ?")
    .bind(ghostId)
    .first<{ seq: number; deleted_at: number | null }>();
  expect(ghostDb?.deleted_at).toBeTruthy();
  const ftsCount = await tdb
    .prepare("SELECT COUNT(*) AS n FROM tomato_mark_fts WHERE rowid = ?")
    .bind(ghostDb!.seq)
    .first<{ n: number }>();
  expect(Number(ftsCount?.n)).toBe(0);

  // Legitimate complete empty list -> cleans remaining remote mirror, still leaves local marks.
  remoteRows = [];
  const r3: any = await handleListMarks(
    { view: "items", origin: "all", book_id: bookId, force_refresh: true },
    ctx,
  );
  await checkOutput("list_marks", r3);
  expect(r3.degraded).toBe(false);
  expect(r3.items.map((x: any) => x.id)).toEqual(["l:private1"]);
});

it("list_marks never reconciles on incomplete pagination or upstream error", async () => {
  const bookId = nextBookId();
  const bmId = "1885918999999999";
  const mirrorId = remoteMarkLocalId(bookId, bmId);

  // Pre-populate mirror row with a clean sync.
  const seedMarks = vi.fn(async () => ({
    json: {
      code: 0,
      data: {
        bookmark_data: [
          {
            bookmark_id: bmId,
            book_id: bookId,
            item_id: "1",
            para_content: "原文",
          },
        ],
        has_more: false,
        next_offset: 1,
      },
    },
    trace: [],
  }));
  await handleListMarks(
    { view: "items", origin: "remote", book_id: bookId, force_refresh: true },
    makeCtx({ usr: { marksRemote: seedMarks } }),
  );

  // Infinite has_more pagination -> fails closed without deleting mirror.
  const marksRemote = vi.fn(async (_k: string, opts: any) => ({
    json: {
      code: 0,
      data: {
        bookmark_data: [
          {
            bookmark_id: bmId,
            book_id: bookId,
            item_id: "1",
            para_content: "原文",
          },
        ],
        has_more: true,
        next_offset: opts.offset + 1,
      },
    },
    trace: [],
  }));
  const incOut: any = await handleListMarks(
    { view: "items", origin: "remote", book_id: bookId, force_refresh: true },
    makeCtx({ usr: { marksRemote } }),
  );
  expect(incOut.degraded).toBe(true);
  expect(marksRemote).toHaveBeenCalledTimes(10);

  const row = await tdb
    .prepare("SELECT deleted_at FROM tomato_marks WHERE id = ?")
    .bind(mirrorId)
    .first<{ deleted_at: number | null }>();
  expect(row?.deleted_at).toBeNull();

  // Upstream non-zero code also leaves mirror intact (served as degraded on origin=all).
  const badMarks = vi.fn(async () => ({
    json: { code: 110001, data: null },
    trace: [],
  }));
  const degradedOut: any = await handleListMarks(
    { view: "items", origin: "all", book_id: bookId, force_refresh: true },
    makeCtx({ usr: { marksRemote: badMarks } }),
  );
  expect(degradedOut.degraded).toBe(true);
  expect(degradedOut.items.some((x: any) => x.id === mirrorId)).toBe(true);
});

it("put_mark(scope=remote) creates and deletes cloud marks via hash lookup with rune offsets and zero double-write", async () => {
  const bookId = nextBookId();
  const itemId = nextItemId();
  const chapterText =
    "😀星辰大海彼岸花开，潮起潮落皆是风景，此处足够长的段落正文用于选区定位与测试。";
  const parsed = parseChapterHtml(
    `<p idx="5">${chapterText}</p><p idx="6">另一段独立正文内容，用于笔记锚点测试。</p>`,
  );
  expect(parsed.valid).toBe(true);
  await saveChapterBody(tdb, store, {
    bookId,
    itemId,
    title: "测试章",
    upstreamVersion: "ver-abc",
    sourceRoute: "104",
    parsed,
    now: now(),
  });

  const cloud = new Map<string, any>();
  let bmCounter = 1900000000000000n;
  const addSpy = vi.fn(async (opts: any) => {
    const outRows = opts.entries.map((e: any) => {
      bmCounter += 7n;
      const bid = String(bmCounter);
      const row = { ...e, bookmark_id: bid };
      cloud.set(bid, row);
      return row;
    });
    return {
      json: { code: 0, data: { bookmark_data: outRows } },
      trace: ["API-168:0"],
    };
  });
  const listSpy = vi.fn(async (_opts: any = {}) => ({
    json: {
      code: 0,
      data: {
        bookmark_data: [...cloud.values()],
        has_more: false,
        next_offset: cloud.size,
      },
    },
    trace: ["API-145:0"],
  }));
  const delSpy = vi.fn(async (opts: any) => {
    for (const id of opts.bookmark_ids) cloud.delete(String(id));
    return {
      json: { code: 0, data: { del_count: opts.bookmark_ids.length } },
      trace: ["API-169:0"],
    };
  });
  const marksRemote = vi.fn(async (kind: string, opts: any) => {
    if (kind === "add") return addSpy(opts);
    if (kind === "delete") return delSpy(opts);
    return listSpy(opts);
  });
  const ctx = makeCtx({ usr: { marksRemote } });

  // 1. Highlight after emoji: rune offset differs from UTF-16 offset by 1.
  const h: any = await handlePutMark(
    {
      scope: "remote",
      action: "upsert",
      kind: "highlight",
      book_id: bookId,
      item_id: itemId,
      para_index: 5,
      quote_text: "星辰大海",
    },
    ctx,
  );
  await checkOutput("put_mark", h);
  const sentEntry = (addSpy.mock.calls[0]![0] as any).entries[0];
  // quote starts after '😀' (rune 1, UTF-16 index 2).
  expect(sentEntry.line_pos.start_word_pos).toBe(1);
  expect(sentEntry.line_pos.end_word_pos).toBe(5);
  expect(sentEntry.para_content).toBe("星辰大海");
  expect(sentEntry.bookmark_form_type).toBe(2);
  expect(sentEntry.is_public).toBe(false);
  expect(sentEntry.item_version).toBe("ver-abc");
  expect(sentEntry.notes).toBeUndefined();
  expect(h.mark?.origin).toBe("remote");
  expect(h.mark_id).toBe(h.mark?.id);
  expect(h.mark?.id).toBe(remoteMarkLocalId(bookId, [...cloud.keys()][0]!));

  // 2. Pure bookmark on another paragraph derives anchor para_content from paragraph.
  const b: any = await handlePutMark(
    {
      scope: "remote",
      action: "upsert",
      kind: "bookmark",
      book_id: bookId,
      item_id: itemId,
      para_index: 6,
    },
    ctx,
  );
  await checkOutput("put_mark", b);
  const bEntry = (addSpy.mock.calls[1]![0] as any).entries[0];
  expect(bEntry.bookmark_form_type).toBe(1);
  expect(bEntry.para_content.length).toBeGreaterThan(0);

  // 3. Remote note (kind note) carries notes.
  const n: any = await handlePutMark(
    {
      scope: "remote",
      action: "upsert",
      kind: "note",
      book_id: bookId,
      item_id: itemId,
      para_index: 6,
      note_text: "🌱".repeat(500),
    },
    ctx,
  );
  expect((addSpy.mock.calls[2]![0] as any).entries[0].notes).toBe(
    "🌱".repeat(500),
  );
  expect(n.mark?.kind).toBe("note");
  expect(n.mark?.note_text).toBe("🌱".repeat(500));

  // Zero local private rows written for remote scope.
  const localCount = await tdb
    .prepare(
      "SELECT COUNT(*) AS n FROM tomato_marks WHERE book_id = ? AND origin = 'local'",
    )
    .bind(bookId)
    .first<{ n: number }>();
  expect(Number(localCount?.n)).toBe(0);

  // Guardrails reject before calling upstream.
  const guardCases: ToolInput<"put_mark">[] = [
    {
      scope: "remote",
      action: "upsert",
      kind: "note",
      book_id: bookId,
      item_id: itemId,
      para_index: 6,
      note_text: "x",
      tags: ["t"],
    },
    {
      scope: "remote",
      action: "upsert",
      kind: "note",
      mark_id: n.mark_id,
      book_id: bookId,
      item_id: itemId,
      para_index: 6,
      note_text: "x",
    },
    {
      scope: "remote",
      action: "upsert",
      kind: "note",
      book_id: bookId,
      item_id: itemId,
      para_index: 6,
      note_text: "字".repeat(501),
    },
    {
      scope: "remote",
      action: "upsert",
      kind: "highlight",
      book_id: bookId,
      item_id: itemId,
      para_index: 6,
      note_text: "混入批注",
    },
    {
      scope: "remote",
      action: "upsert",
      kind: "highlight",
      book_id: bookId,
      item_id: itemId,
      para_index: 999,
      quote_text: "不存在",
    },
  ];
  for (const gc of guardCases) {
    await expect(handlePutMark(gc, ctx)).rejects.toBeInstanceOf(
      TomatoInputError,
    );
  }
  expect(addSpy).toHaveBeenCalledTimes(3);

  // 4. Delete by mirror mark_id -> forward hash lookup matches exact bookmark_id only.
  const hDel: any = await handlePutMark(
    { scope: "remote", action: "delete", mark_id: h.mark_id },
    ctx,
  );
  await checkOutput("put_mark", hDel);
  expect(hDel.deleted).toBe(true);
  expect(delSpy).toHaveBeenCalledTimes(1);
  const sentDelIds = (delSpy.mock.calls[0]![0] as any).bookmark_ids;
  expect(sentDelIds).toHaveLength(1);
  expect(cloud.has(String(sentDelIds[0]))).toBe(false);
  expect(cloud.size).toBe(2); // other 2 cloud marks untouched

  // Target local mirror soft-deleted; other remote mirror rows stay active.
  const rows = await tdb
    .prepare(
      "SELECT id, deleted_at FROM tomato_marks WHERE book_id = ? AND origin = 'remote' AND deleted_at IS NULL",
    )
    .bind(bookId)
    .all<{ id: string }>();
  expect(rows.results.map((r) => r.id).sort()).toEqual(
    [b.mark_id, n.mark_id].sort(),
  );

  // Local scope put_mark never calls remote marksRemote.
  marksRemote.mockClear();
  const input = tomatoTools.find((t) => t.name === "put_mark")!.inputSchemaObj;
  const local = {
    action: "upsert",
    kind: "note",
    book_id: bookId,
    item_id: itemId,
    note_text: "🌱".repeat(4000),
  } as const;
  input.parse(local);
  expect(
    input.safeParse({ ...local, note_text: local.note_text + "字" }).success,
  ).toBe(false);
  const localMark: any = await handlePutMark(local, ctx);
  expect(localMark.mark?.note_text).toBe(local.note_text);
  await checkOutput("put_mark", localMark);
  expect(marksRemote).not.toHaveBeenCalled();
  expect(localMark.mark?.origin).toBe("local");

  // A new binding writes after its isolation gate, then a first list must retain it.
  cloud.clear();
  ctx.account = {
    connected: true,
    session_status: "active",
    auth_method: "qr",
    connected_at: now(),
    last_verified_at: now(),
    display_name: null,
    account_id: null,
    last_error_code: null,
  };
  ctx.accountScope = "epoch:B";
  ctx.withActiveBinding = async (write) => write();
  const fresh: any = await handlePutMark(
    {
      scope: "remote",
      action: "upsert",
      kind: "highlight",
      book_id: bookId,
      item_id: itemId,
      para_index: 5,
      quote_text: "星辰大海",
    },
    ctx,
  );
  const freshId = fresh.mark_id;
  expect(
    await tdb
      .prepare("SELECT id FROM tomato_marks WHERE id IN (?,?)")
      .bind(b.mark_id, n.mark_id)
      .first(),
  ).toBeNull();
  marksRemote.mockClear();
  const afterFirstList: any = await handleListMarks(
    { view: "items", origin: "remote" },
    ctx,
  );
  expect(marksRemote).not.toHaveBeenCalled();
  expect(afterFirstList.items.map((x: any) => x.id)).toEqual([freshId]);
  expect(afterFirstList.items[0].quote_text).toBe("星辰大海");
  const fts = await tdb
    .prepare(
      "SELECT COUNT(*) AS n FROM tomato_mark_fts WHERE rowid = (SELECT seq FROM tomato_marks WHERE id = ?)",
    )
    .bind(freshId)
    .first<{ n: number }>();
  expect(Number(fts?.n)).toBe(1);
  let active = true;
  ctx.withActiveBinding = async (write) => {
    if (!active) throw new Error("binding changed");
    await write();
  };
  marksRemote
    .mockImplementationOnce(async () => listSpy())
    .mockImplementationOnce(async (opts) => {
      active = false;
      return { json: { code: 0, data: { del_count: 1 } }, trace: [] };
    });
  await expect(
    handlePutMark({ scope: "remote", action: "delete", mark_id: freshId }, ctx),
  ).rejects.toThrow("binding changed");
  expect(
    await tdb
      .prepare("SELECT deleted_at FROM tomato_marks WHERE id=?")
      .bind(freshId)
      .first(),
  ).toEqual({ deleted_at: null });
  active = true;
  marksRemote.mockImplementationOnce(async (_kind, opts) => {
    active = false;
    return addSpy(opts);
  });
  await expect(
    handlePutMark(
      {
        scope: "remote",
        action: "upsert",
        kind: "highlight",
        book_id: bookId,
        item_id: itemId,
        para_index: 5,
        quote_text: "星辰大海",
      },
      ctx,
    ),
  ).rejects.toThrow("binding changed");
  expect(
    await tdb
      .prepare(
        "SELECT COUNT(*) AS n FROM tomato_marks WHERE origin='remote' AND book_id=?",
      )
      .bind(bookId)
      .first(),
  ).toEqual({ n: 1 });
});

it("projects book and account fields, joins the current binding and measures structured pages", async () => {
  const book_id = nextBookId(),
    item_id = nextItemId(),
    latest = nextItemId(),
    ms = now();
  const fixture = (name: string) =>
    JSON.parse(readFileSync("tests/fixtures/tomato/" + name + ".json", "utf8"));
  const ctx = makeCtx({
    pub: {
      bookDetail: async () => ({
        data: {
          book_name: "测试",
          author: "作者",
          author_id: "2_90",
          forum_id: "11",
          first_chapter_item_id: "22",
          first_chapter_title: "首章",
          finish_rate_10: "0.87",
          dianfeng_rank_label: {
            main: { content: "top" },
            sub: { content: "sub" },
          },
          thumb_url: "cover",
          score: "9.1",
          tags: "科幻,都市",
          category: "科幻",
          word_number: "12000",
          creation_status: "1",
          serial_count: "99",
          last_chapter_item_id: latest,
          last_chapter_title: "旧章",
          last_chapter_update_time: ms / 1000,
          read_count: "20",
          sub_info: "20人在读",
          listen_count: "9",
          all_bookshelf_count: "8",
          sub_abstract: "短简介",
          role: "主角",
          chase_book_state: "1",
        },
        trace: [],
      }),
      summaries: async () => ({
        data: [{ item_id, summary: "章节摘要", is_review: 1 }],
        trace: [],
      }),
      itemInfo: async () => ({
        data: [
          {
            item_id,
            title: "章节",
            is_review: 0,
            need_unlock: true,
            ad_for_free: 1,
            first_pass_time: "42",
          },
        ],
        trace: [],
      }),
      bookView: async (
        view: string,
        args: { author_id?: string; post_id?: string },
      ) => ({
        data:
          view === "author"
            ? {
                user_id: args.author_id,
                user_name: "reader",
                description: "bio",
                read_book_num: "5",
                read_book_time: 10,
                recv_digg_num: 3,
                fans_num: 0,
                follow_user_num: 1,
                ugc_savior_comment_count: 4,
                has_medal: false,
                user_read_time_tag: {
                  read_time_this_month: "2h",
                  read_time_this_month_rank: "90%",
                  read_minute_total: 123,
                },
              }
            : args.post_id === "456"
              ? { content: "正文" }
              : {
                  ...fixture("short_story_102"),
                  digg_cnt: "2",
                  reply_cnt: 3,
                  has_digg: false,
                  create_time: 123,
                  post_type: 5,
                  tags: ["test"],
                  book_card: { book_id: "12", book_name: "book" },
                  user_info: { user_id: 6, user_name: "writer" },
                },
        trace: [],
      }),
      communityRead: async (kind: string) => ({
        json:
          kind === "circle_forum"
            ? {
                code: 0,
                data: {
                  forum_data: {
                    forum_id: "11",
                    title: "book",
                    join_count: 5,
                    post_count: 6,
                    topic_count: 7,
                    deleted: 0,
                    not_allowed_add_book: true,
                  },
                  item_related_count: 1,
                  has_hot_comment: true,
                },
              }
            : fixture("book_reviews_105"),
        trace: [],
      }),
      search: async () => ({ json: fixture("search_072_hot"), trace: [] }),
    },
    usr: {
      progressList: async () => ({ list: [item_id, item_id], trace: [] }),
      shelfList: async () => ({
        json: {
          code: 0,
          data: {
            data_list: [
              {
                book_id,
                book_name: "测试",
                last_chapter_title: "新章",
                last_chapter_update_time: (ms + 1000) / 1000,
              },
            ],
          },
        },
        trace: [],
      }),
      messages: async () => ({
        json: { data: { fans_count: 1, im_msg_count: 2 } },
        trace: [],
      }),
    },
  });
  ctx.account = {
    connected: true,
    session_status: "active",
    auth_method: "qr",
    connected_at: ms - 100,
    last_verified_at: ms,
    display_name: null,
    account_id: null,
    last_error_code: null,
  };
  ctx.withActiveBinding = async (write) => write();
  const sizes: Record<string, number> = {};
  async function call(
    name: Parameters<typeof executeTomatoTool>[0],
    args: Record<string, unknown>,
  ) {
    const def = tomatoTools.find((t) => t.name === name)!;
    const out = await executeTomatoTool(
      name,
      def.inputSchemaObj.parse(args),
      ctx,
    );
    const parsed = def.output.parse(out.data);
    const bytes = Buffer.byteLength(JSON.stringify(parsed));
    expect(bytes).toBeLessThan(24576);
    const key = name + "." + (args.view ?? args.mode ?? args.kind ?? "default");
    sizes[key] = Math.max(sizes[key] ?? 0, bytes);
    return parsed as any;
  }
  const first = await call("get_book", { book_id, force_refresh: true });
  expect(first.book).toMatchObject({
    author_id: "2_90",
    forum_id: "11",
    first_chapter_item_id: "22",
    first_chapter_title: "首章",
    finish_rate_10: "0.87",
    dianfeng_rank_label: { main: "top", sub: "sub" },
    tags: ["科幻", "都市"],
    latest_chapter_id: latest,
    latest_chapter_at: ms,
    read_count: 20,
    listen_count: 9,
    all_bookshelf_count: 8,
    read_count_text: "20人在读",
    sub_abstract: "短简介",
    role: "主角",
    chase_book_state: "1",
    creation_status: "updated_today",
  });
  expect((await call("get_book", { book_id })).book).toEqual(first.book);
  expect(
    (await call("get_book", { view: "author", author_id: "90" })).author,
  ).toMatchObject({
    author_id: "90",
    bio: "bio",
    stats: {
      read_book_num: 5,
      read_book_time: 10,
      recv_digg_num: 3,
      fans_num: 0,
      follow_user_num: 1,
      ugc_savior_comment_count: 4,
      has_medal: false,
    },
    user_read_time_tag: {
      read_time_this_month: "2h",
      read_time_this_month_rank: "90%",
      read_minute_total: 123,
    },
  });
  expect(
    (await call("get_book", { view: "short_story", post_id: "456" }))
      .short_story.text,
  ).toBe("正文");
  expect(
    await call("list_community", { kind: "circle_forum", book_id, item_id }),
  ).toMatchObject({
    forum_id: "11",
    forum: {
      title: "book",
      join_count: 5,
      post_count: 6,
      topic_count: 7,
      deleted: false,
      not_allowed_add_book: true,
      item_related_count: 1,
      has_hot_comment: true,
    },
  });
  const story = fixture("short_story_102");
  expect(
    (await call("get_book", { view: "short_story", post_id: "123" }))
      .short_story,
  ).toMatchObject({
    title: story.title,
    digg_cnt: 2,
    reply_cnt: 3,
    has_digg: false,
    create_time: 123,
    post_type: 5,
    tags: ["test"],
    book_card: { book_id: "12", title: "book" },
    user_info: { user_id: "6", user_name: "writer" },
    relate_book_id: String(story.relate_book_id),
    relate_item_id: String(story.relate_item_id),
  });
  await tdb.batch([
    tdb
      .prepare(
        "UPDATE tomato_books SET toc_md5='toc',toc_fetched_at=? WHERE book_id=?",
      )
      .bind(ms, book_id),
    tdb
      .prepare(
        "INSERT INTO tomato_chapters(book_id,item_id,chapter_order,title,volume_name,upstream_version,body_source_version,content_md5,active_r2_key,active_char_count,active_para_count,body_fetched_at,updated_at) VALUES(?,?,7,'章节','卷二','2','1','hash','key',82,3,?,?)",
      )
      .bind(book_id, item_id, ms, ms),
    tdb
      .prepare(
        "INSERT INTO tomato_progress(book_id,item_id,chapter_order,chapter_title,read_timestamp_ms,progress_rate,source,synced_at) VALUES(?,?,7,'读到',?,0.25,'upstream',?)",
      )
      .bind(book_id, item_id, ms - 10, ms),
    tdb
      .prepare(
        "INSERT INTO tomato_shelf(book_id,group_id,group_name,in_shelf,add_shelf_time,last_operate_time,modify_time,synced_at) VALUES(?,'12','分组',1,?,?,?,?)",
      )
      .bind(book_id, ms, ms, ms, ms),
    tdb
      .prepare(
        "UPDATE tomato_app_state SET shelf_fetched_at=?,progress_fetched_at=?,snapshot_week='2027-W01',snapshot_at=? WHERE id=1",
      )
      .bind(ms, ms, ms),
  ]);
  const ids = { book_id, item_ids: [item_id] };
  const summary = await call("get_directory", { mode: "summaries", ...ids });
  expect(summary.chapters[0]).toMatchObject({
    order: 7,
    volume_name: "卷二",
    version: "2",
    archived: true,
    summary: "章节摘要",
    is_review: true,
  });
  const toc = await call("get_directory", { mode: "toc", book_id });
  expect(toc.toc_md5).toBe("toc");
  for (const key of ["summary", "summary_text", "version", "content_md5", "book_id"])
    expect(toc.chapters[0]).not.toHaveProperty(key);
  expect(toc.chapters[0]).toMatchObject({
    active_char_count: 82,
    active_para_count: 3,
    has_version_update: true,
    body_fetched_at: ms,
  });
  expect(
    (await call("get_directory", { mode: "item_info", ...ids })).chapters[0],
  ).toMatchObject({
    book_id,
    version: "2",
    content_md5: "hash",
    is_review: false,
    need_unlock: true,
    ad_for_free: true,
    first_pass_time: 42,
  });
  expect((await call("get_book", { book_id })).book.in_bookshelf).toBe(true);
  const shelf = await call("list_shelf", { view: "shelf", group_name: "分组" });
  for (const key of [
    "cover_url",
    "group_id",
    "add_shelf_time",
    "modify_time",
    "last_operate_time",
    "synced_at",
  ])
    expect(shelf.items[0]).not.toHaveProperty(key);
  const details = await call("list_shelf", {
    group_name: "分组",
    include_meta: true,
  });
  expect(details.items[0]).toMatchObject({
    group_id: "12",
    add_shelf_time: ms,
    modify_time: ms,
    last_operate_time: ms,
    synced_at: ms,
  });
  expect(shelf.items[0]).toMatchObject({
    score: 9.1,
    word_count: 12000,
    category: "科幻",
    chapter_order: 7,
    has_unread_update: true,
  });
  for (const view of ["chase", "history"]) {
    const page = await call("list_shelf", { view, force_refresh: true });
    expect(page.items[0]).toMatchObject({
      latest_chapter_title: "新章",
      current_chapter_title: "读到",
      has_unread_update: true,
      progress_rate: 0.25,
      cover_url: "cover",
      serial_count: 99,
    });
  }
  expect(
    (await call("get_progress", { view: "book", book_id })).items[0],
  ).toMatchObject({
    source: "upstream",
    synced_at: ms,
    chapter_count: 99,
  });
  expect(
    await call("get_progress", { view: "read_chapters", book_id }),
  ).toMatchObject({ total_chapters: 99, read_count: 1 });
  expect(await call("get_library_status", { book_id })).toMatchObject({
    account: { auth_method: "qr", connected_at: ms - 100 },
    library: {
      progress_fetched_at: ms,
      shelf_fetched_at: ms,
      history_fetched_at: ms,
      snapshot_at: ms,
    },
    book_status: {
      title: "测试",
      latest_chapter_title: "新章",
      detail_fetched_at: ms,
      toc_fetched_at: ms,
    },
  });
  await call("list_community", { kind: "book_reviews", book_id });
  await call("search_books", { mode: "hot" });
  await call("list_messages", { view: "summary" });
  await tdb
    .prepare(
      "INSERT INTO tomato_marks(id,origin,kind,book_id,item_id,quote_text,note_text,tags_json,created_at,updated_at) VALUES(?,'local','note',?,?,'','笔记','[]',?,?)",
    )
    .bind("l:" + book_id, book_id, item_id, ms, ms)
    .run();
  const books = await call("list_marks", { view: "books", origin: "local" });
  expect(
    books.books.find((b: { book_id: string }) => b.book_id === book_id),
  ).toMatchObject({
    author: "作者",
    cover_url: "cover",
    last_mark_at: new Date(ms).toISOString(),
  });
  expect(
    (await call("list_marks", { view: "items", origin: "local", book_id }))
      .items[0].created_at,
  ).toBe(new Date(ms).toISOString());
  const extra = Array.from({ length: 12 }, () => nextItemId());
  await tdb.batch(
    extra.map((id, i) =>
      tdb
        .prepare(
          "INSERT INTO tomato_chapters(book_id,item_id,chapter_order,title,summary_text,updated_at) VALUES(?,?,?,'续章',?,?)",
        )
        .bind(book_id, id, 8 + i, "摘".repeat(900), ms),
    ),
  );
  const seen: string[] = [];
  let offset: number | null = 0;
  do {
    const page = await call("get_directory", {
      book_id,
      mode: "toc",
      limit: 200,
      offset,
    });
    seen.push(...page.chapters.map((c: { item_id: string }) => c.item_id));
    expect(seen.length).toBeLessThanOrEqual(13);
    offset = page.next_offset;
  } while (offset !== null);
  expect(seen).toEqual([item_id, ...extra]);
  ctx.account.connected_at = ms + 1;
  expect(
    (await call("list_shelf", { view: "chase", force_refresh: true })).items[0],
  ).not.toHaveProperty("current_chapter_title");
  expect(
    (await call("get_book", { book_id })).book.in_bookshelf,
  ).toBeUndefined();
  if (process.env.TOMATO_PAGE_CAPTURE)
    writeFileSync(process.env.TOMATO_PAGE_CAPTURE, JSON.stringify(sizes));
});
it("isolates remote marks by binding generation while preserving local marks", async () => {
  const bookId = nextBookId();
  const itemId = nextItemId();
  const ctx = makeCtx({
    usr: {
      marksRemote: async (view: string) =>
        view === "books"
          ? {
              json: {
                code: 0,
                data: {
                  personal_bookmark_data: [],
                  has_more: false,
                },
              },
              trace: [],
            }
          : {
              json: {
                code: 0,
                data: { bookmark_data: [], has_more: false },
              },
              trace: [],
            },
    },
  });
  ctx.account = {
    connected: true,
    session_status: "active",
    auth_method: "qr",
    connected_at: now(),
    last_verified_at: now(),
    display_name: null,
    account_id: null,
    last_error_code: null,
  };
  ctx.accountScope = "p1-isolation-A";
  ctx.withActiveBinding = async (write) => write();

  await handleListMarks(
    { view: "items", origin: "remote", book_id: bookId, force_refresh: true },
    ctx,
  );
  await ctx.db
    .prepare(
      "INSERT INTO tomato_marks(id,origin,kind,book_id,item_id,quote_text,note_text,tags_json,created_at,updated_at) VALUES(?,'remote','highlight',?,?,?,'','[]',?,?)",
    )
    .bind("a-mark", bookId, itemId, "历史划线", now() - 100000, now() - 100000)
    .run();
  await ctx.db
    .prepare(
      "INSERT INTO tomato_marks(id,origin,kind,book_id,item_id,quote_text,note_text,tags_json,created_at,updated_at) VALUES(?,'local','note',?,?,?,'私有笔记','[]',?,?)",
    )
    .bind("local-mark", bookId, itemId, "", now() - 50000, now() - 50000)
    .run();

  const sameGeneration: any = await handleListMarks(
    { view: "items", origin: "remote", book_id: bookId },
    ctx,
  );
  expect(sameGeneration.items.map((x: any) => x.id)).toEqual(["a-mark"]);
  expect(sameGeneration.items[0]?.updated_at).toBe(
    new Date(now() - 100000).toISOString(),
  );
  ctx.api.usr.marksRemote = async () => {
    throw new Error("offline");
  };
  const sameGenerationBooks: any = await handleListMarks(
    { view: "books", origin: "remote", force_refresh: true },
    ctx,
  );
  expect(sameGenerationBooks.degraded).toBe(true);
  expect(sameGenerationBooks.books).toContainEqual(
    expect.objectContaining({
      book_id: bookId,
      remote_highlights: 1,
      last_mark_at: new Date(now() - 100000).toISOString(),
    }),
  );

  ctx.account.connected = false;
  const offline: any = await handleListMarks({ view: "books" }, ctx);
  expect(offline.books).toContainEqual(
    expect.objectContaining({
      book_id: bookId,
      remote_highlights: 0,
      last_mark_at: new Date(now() - 50000).toISOString(),
    }),
  );
  ctx.account.connected = true;
  ctx.accountScope = "p1-isolation-B";
  const switchedBooks: any = await handleListMarks(
    { view: "books", origin: "all", force_refresh: true },
    ctx,
  );
  expect(switchedBooks.books).toContainEqual(
    expect.objectContaining({
      book_id: bookId,
      remote_highlights: 0,
      last_mark_at: new Date(now() - 50000).toISOString(),
    }),
  );
  const switchedItems: any = await handleListMarks(
    { view: "items", origin: "remote" },
    ctx,
  );
  expect(switchedItems.items).toEqual([]);

  ctx.account = { ...ctx.account, connected: false, session_status: "unbound" };
  const disconnected: any = await handleListMarks(
    { view: "books", origin: "all" },
    ctx,
  );
  expect(disconnected.books).toContainEqual(
    expect.objectContaining({
      book_id: bookId,
      remote_highlights: 0,
      last_mark_at: new Date(now() - 50000).toISOString(),
    }),
  );
  const local: any = await handleListMarks(
    { view: "items", origin: "local", book_id: bookId },
    ctx,
  );
  expect(local.items.map((x: any) => x.id)).toEqual(["local-mark"]);
});

it("merges latest chapter triples atomically for same title, new ID and missing fields", async () => {
  const book_id = nextBookId();
  const card = {
    book_id,
    title: "书",
    author: "",
    cover_url: "",
    category: "",
    abstract: "",
  };
  const load = () =>
    tdb
      .prepare(
        "SELECT latest_chapter_id,latest_chapter_title,latest_chapter_at FROM tomato_books WHERE book_id=?",
      )
      .bind(book_id)
      .first();
  await upsertBooks(
    tdb,
    [
      {
        ...card,
        latest_chapter_id: "101",
        latest_chapter_title: "第98章",
        latest_chapter_at: 100,
      },
      { ...card, latest_chapter_title: "第98章", latest_chapter_at: 200 },
      card,
    ],
    now(),
  );
  expect(await load()).toEqual({
    latest_chapter_id: "101",
    latest_chapter_title: "第98章",
    latest_chapter_at: 200,
  });
  await upsertBooks(tdb, [{ ...card, latest_chapter_id: "102" }], now());
  expect(await load()).toEqual({
    latest_chapter_id: "102",
    latest_chapter_title: null,
    latest_chapter_at: null,
  });
  await upsertBooks(
    tdb,
    [
      {
        ...card,
        latest_chapter_id: "102",
        latest_chapter_title: "第99章",
        latest_chapter_at: 300,
      },
      { ...card, latest_chapter_at: 400 },
    ],
    now(),
  );
  expect(await load()).toEqual({
    latest_chapter_id: null,
    latest_chapter_title: null,
    latest_chapter_at: 400,
  });
});
it("clears a stale latest chapter id when chase supplies only a newer title", async () => {
  const bookId = nextBookId();
  const oldId = nextItemId();
  let oldSnapshot = true;
  const ctx = makeCtx({
    pub: {
      bookDetail: async () => ({
        data: {
          book_name: "跨接口书",
          author: "作者",
          creation_status: "1",
          serial_count: "20",
          last_chapter_item_id: oldId,
          last_chapter_title: "第98章",
          last_chapter_update_time: now() / 1000,
        },
        trace: [],
      }),
    },
    usr: {
      shelfList: async () => ({
        json: {
          code: 0,
          data: {
            data_list: [
              {
                book_id: bookId,
                book_name: "跨接口书",
                ...(oldSnapshot
                  ? {
                      last_chapter_item_id: oldId,
                      last_chapter_title: "第98章",
                      last_chapter_update_time: now() / 1000,
                    }
                  : {
                      last_chapter_title: "第99章",
                      last_chapter_update_time: (now() + 1000) / 1000,
                    }),
              },
            ],
          },
        },
        trace: [],
      }),
    },
  });
  ctx.account = {
    connected: true,
    session_status: "active",
    auth_method: "qr",
    connected_at: now() - 100,
    last_verified_at: now(),
    display_name: null,
    account_id: null,
    last_error_code: null,
  };
  ctx.withActiveBinding = async (write) => write();
  await handleGetBook({ book_id: bookId, force_refresh: true }, ctx);
  await ctx.db
    .prepare(
      "INSERT INTO tomato_progress(book_id,item_id,chapter_title,read_timestamp_ms,progress_rate,source,synced_at) VALUES(?,?,?, ?,0.2,'upstream',?)",
    )
    .bind(bookId, oldId, "第98章", now(), now())
    .run();
  const cached = await handleListShelf(
    { view: "history", force_refresh: true },
    ctx,
  );
  expect(cached.items[0]?.latest_chapter_id).toBe(oldId);
  oldSnapshot = false;
  await handleListShelf({ view: "chase", force_refresh: true }, ctx);
  const history = await handleListShelf({ view: "history" }, ctx);
  expect(history.freshness.cached).toBe(true);
  expect(history.items[0]).not.toHaveProperty("latest_chapter_id");
  expect(history.items[0]).toMatchObject({
    latest_chapter_title: "第99章",
    has_unread_update: true,
  });
  const row = await ctx.db
    .prepare(
      "SELECT latest_chapter_id,latest_chapter_title,latest_chapter_at FROM tomato_books WHERE book_id=?",
    )
    .bind(bookId)
    .first<Record<string, unknown>>();
  expect(row).toMatchObject({
    latest_chapter_id: null,
    latest_chapter_title: "第99章",
  });
  const shelf: any = await handleListShelf({ view: "chase" }, ctx);
  expect(shelf.items[0]).toMatchObject({
    latest_chapter_title: "第99章",
    has_unread_update: true,
  });
  expect(shelf.items[0]).not.toHaveProperty("latest_chapter_id");
  const book: any = await handleGetBook({ book_id: bookId }, ctx);
  expect(book.book).not.toHaveProperty("latest_chapter_id");
  expect(book.book.latest_chapter_title).toBe("第99章");
  const progress: any = await handleGetProgress(
    { view: "book", book_id: bookId },
    ctx,
  );
  expect(progress.items[0]).not.toHaveProperty("latest_chapter_id");
});

it("list_shelf chase view maps fields without polluting shelf and reflects empty chase list", async () => {
  const bookId = nextBookId();
  const shelfList = vi
    .fn()
    .mockResolvedValueOnce({
      json: {
        code: 0,
        data: {
          data_list: [
            {
              book_id: bookId,
              book_name: "追更书名",
              author: "作者名",
              last_chapter_title: "第99章 最新更新",
              last_publish_time: "1798171210",
              book_type: 0,
            },
          ],
        },
      },
      trace: ["API-170:0"],
    })
    .mockResolvedValueOnce({
      json: { code: 0, data: { data_list: null } },
      trace: ["API-170:0"],
    });
  const ctx = makeCtx({ usr: { shelfList } });

  const r1: any = await handleListShelf(
    { view: "chase", force_refresh: true },
    ctx,
  );
  await checkOutput("list_shelf", r1);
  expect(r1.total).toBe(1);
  expect(r1.items[0]).toMatchObject({
    book_id: bookId,
    title: "追更书名",
    author: "作者名",
    latest_chapter_title: "第99章 最新更新",
    latest_chapter_at: 1798171210000,
    archived_chapters: 0,
  });

  expect(r1.items[0]).not.toHaveProperty("current_chapter_title");
  // Chasing does not add book to regular shelf mirror.
  const shelfRow = await tdb
    .prepare(
      "SELECT COUNT(*) AS n FROM tomato_shelf WHERE book_id = ? AND in_shelf = 1",
    )
    .bind(bookId)
    .first<{ n: number }>();
  expect(Number(shelfRow?.n)).toBe(0);

  // Empty chase list is meaningful and not masked by old cached snapshot.
  const r2: any = await handleListShelf(
    { view: "chase", force_refresh: true },
    ctx,
  );
  expect(r2.items).toEqual([]);
  expect(r2.total).toBe(0);
});

it("update_shelf chase actions never write tomato_shelf and bound batch size", async () => {
  const bids = [nextBookId(), nextBookId()];
  const shelfWrite = vi.fn(async () => ({
    json: { code: 0, data: { fail_bookids: null } },
    trace: ["API-171:0"],
  }));
  const ctx = makeCtx({ usr: { shelfWrite } });

  for (const action of ["add_chase", "remove_chase"] as const) {
    const out: any = await handleUpdateShelf({ action, book_ids: bids }, ctx);
    await checkOutput("update_shelf", out);
    expect(out.updated_count).toBe(2);
  }
  expect(shelfWrite).toHaveBeenNthCalledWith(
    1,
    "add_chase",
    bids,
    expect.objectContaining({ now: expect.any(Number) }),
  );
  expect(shelfWrite).toHaveBeenNthCalledWith(
    2,
    "remove_chase",
    bids,
    expect.objectContaining({ now: expect.any(Number) }),
  );

  const n = await tdb
    .prepare("SELECT COUNT(*) AS n FROM tomato_shelf WHERE book_id IN (?, ?)")
    .bind(...bids)
    .first<{ n: number }>();
  expect(Number(n?.n)).toBe(0);

  await expect(
    handleUpdateShelf(
      {
        action: "add_chase",
        book_ids: Array.from({ length: 6 }, (_, i) => String(100 + i)),
      },
      ctx,
    ),
  ).rejects.toBeInstanceOf(TomatoInputError);
  expect(shelfWrite).toHaveBeenCalledTimes(2);
});

it("list_community comment_detail and post_community delete actions validate inputs and outputs", async () => {
  const bookId = nextBookId();
  const cid = "7724701614108902206";
  const pubRead = vi.fn(async (..._a: any[]) => ({
    json: {
      code: 0,
      data: {
        comment: {
          comment_id: cid,
          text: "单条评论正文",
          service_id: 1,
          can_user_del: false,
          digg_count: 2,
          reply_count: 0,
          user_info: { user_name: "书友" },
        },
        reply_count: 0,
      },
    },
    trace: ["API-163:0"],
  }));
  const ctx = makeCtx({ pub: { communityRead: pubRead } });
  const detail: any = await handleListCommunity(
    {
      kind: "comment_detail",
      book_id: bookId,
      comment_id: cid,
      force_refresh: true,
    },
    ctx,
  );
  await checkOutput("list_community", detail);
  expect(detail.comments).toHaveLength(1);
  expect(detail.comments![0]).toMatchObject({
    comment_id: cid,
    service_id: 1,
  });
  expect("can_user_del" in detail.comments![0]!).toBe(false);
  expect(detail.has_more).toBe(false);
  expect(detail.next_offset).toBeNull();
  expect(detail.next_cursor).toBeNull();
  expect(pubRead.mock.calls[0]![0] as string).toBe("comment_detail");
  expect((pubRead.mock.calls[0]![1] as any).service_id).toBeUndefined();
  await handleListCommunity(
    {
      kind: "comment_detail",
      book_id: bookId,
      comment_id: detail.comments[0].comment_id,
      service_id: 1,
    },
    ctx,
  );
  expect((pubRead.mock.calls[1]![1] as any).service_id).toBe(1);

  await expect(
    handleListCommunity({ kind: "comment_detail", book_id: bookId }, ctx),
  ).rejects.toMatchObject({ code: "INVALID_ARGUMENTS" });

  const communityWrite = vi.fn(async (action: string, args: any) => {
    if (action === "delete_reply")
      return {
        data: {
          ok: true as const,
          reply_id: String(args.reply_id),
          parent_comment_id: String(args.parent_comment_id),
        },
        trace: ["API-173:0"],
      };
    return {
      data: { ok: true as const, comment_id: String(args.comment_id) },
      trace: ["API-172:0"],
    };
  });
  const wctx = makeCtx({ usr: { communityWrite } });

  await expect(
    handlePostCommunity({ action: "delete_comment", book_id: bookId }, wctx),
  ).rejects.toBeInstanceOf(TomatoInputError);
  await expect(
    handlePostCommunity(
      { action: "delete_reply", book_id: bookId, reply_id: cid },
      wctx,
    ),
  ).rejects.toBeInstanceOf(TomatoInputError);
  expect(communityWrite).not.toHaveBeenCalled();

  const delC: any = await handlePostCommunity(
    { action: "delete_comment", book_id: bookId, comment_id: cid },
    wctx,
  );
  await checkOutput("post_community", delC);
  expect(delC).toMatchObject({ ok: true, comment_id: cid });

  const delR: any = await handlePostCommunity(
    {
      action: "delete_reply",
      book_id: bookId,
      parent_comment_id: cid,
      reply_id: "7724706075073020697",
    },
    wctx,
  );
  await checkOutput("post_community", delR);
  expect(delR).toMatchObject({
    ok: true,
    reply_id: "7724706075073020697",
    parent_comment_id: cid,
  });
});

it("P1-1a: cross-chapter chapter-only progress never inherits old paragraph_id", async () => {
  const bookId = nextBookId();
  const itemA = nextItemId();
  const itemB = nextItemId();
  await tdb.batch([
    tdb
      .prepare(
        "INSERT INTO tomato_books (book_id, title, created_at, updated_at) VALUES (?, '跨章书', 1, 1)",
      )
      .bind(bookId),
    tdb
      .prepare(
        `INSERT INTO tomato_progress (book_id, item_id, chapter_order, chapter_title, paragraph_id, paragraph_offset, progress_rate, read_timestamp_ms, source, synced_at)
         VALUES (?, ?, 10, 'A章', '99', 11, 0.4, ?, 'upstream', ?)`,
      )
      .bind(bookId, itemA, now() - 50_000, now()),
  ]);
  const ctx = makeCtx({
    usr: {
      progressList: async (kind: string, opts: any) => {
        if (kind === "all") return { list: [], json: {}, trace: [] };
        expect(opts).toEqual({ book_ids: [bookId] });
        return {
          list: [
            {
              book_id: bookId,
              item_id: itemB,
              title: "B章",
              progress_rate: "0.5",
              read_timestamp_ms: String(now() - 10_000),
            },
          ],
          json: {},
          trace: [],
        };
      },
    },
  });
  const out: any = await handleGetProgress(
    { view: "book", book_id: bookId, force_refresh: true },
    ctx,
  );
  expect(out.items[0]).toMatchObject({
    item_id: itemB,
    paragraph_id: null,
    paragraph_offset: 0,
    precision: "chapter",
  });
});

it("P1-1b: same-timestamp lower precision or invalid 137 paragraph_id never clobbers precise paragraph", async () => {
  const bookId = nextBookId();
  const itemId = nextItemId();
  const ts = now() - 20_000;
  await tdb.batch([
    tdb
      .prepare(
        "INSERT INTO tomato_books (book_id, title, created_at, updated_at) VALUES (?, '同刻书', 1, 1)",
      )
      .bind(bookId),
    tdb
      .prepare(
        `INSERT INTO tomato_progress (book_id, item_id, chapter_order, chapter_title, paragraph_id, paragraph_offset, progress_rate, read_timestamp_ms, source, synced_at)
         VALUES (?, ?, 10, '章', '99', 11, 0.5, ?, 'upstream', ?)`,
      )
      .bind(bookId, itemId, ts, ts),
  ]);
  // Path 164: same timestamp, no paragraph_id.
  await handleGetProgress(
    { view: "book", book_id: bookId, force_refresh: true },
    makeCtx({
      usr: {
        progressList: async (kind: string) =>
          kind === "all"
            ? { list: [], json: {}, trace: [] }
            : {
                list: [
                  {
                    book_id: bookId,
                    item_id: itemId,
                    paragraph_id: "",
                    paragraph_offset: 3,
                    progress_rate: "0.5",
                    read_timestamp_ms: String(ts),
                  },
                ],
                json: {},
                trace: [],
              },
      },
    }),
  );
  // Path 137: same timestamp, non-empty invalid paragraph_id "abc".
  await handleGetProgress(
    { view: "all", force_refresh: true },
    makeCtx({
      usr: {
        progressList: async (kind: string) =>
          kind === "all"
            ? {
                list: [
                  {
                    book_id: bookId,
                    item_id: itemId,
                    paragraph_id: "abc",
                    read_timestamp_ms: ts,
                  },
                ],
                json: {},
                trace: [],
              }
            : { list: [], json: {}, trace: [] },
      },
    }),
  );
  const row = await tdb
    .prepare(
      "SELECT paragraph_id, paragraph_offset FROM tomato_progress WHERE book_id = ?",
    )
    .bind(bookId)
    .first<{ paragraph_id: string; paragraph_offset: number }>();
  expect(row?.paragraph_id).toBe("99");
  expect(row?.paragraph_offset).toBe(11);
});

it("P1-1c: missing read time normalizes to 0 (not now) and never overwrites a newer record", async () => {
  const bookId = nextBookId();
  const itemId = nextItemId();
  const ts = now() - 30_000;
  await tdb.batch([
    tdb
      .prepare(
        "INSERT INTO tomato_books (book_id, title, created_at, updated_at) VALUES (?, '无时间书', 1, 1)",
      )
      .bind(bookId),
    tdb
      .prepare(
        `INSERT INTO tomato_progress (book_id, item_id, chapter_order, chapter_title, paragraph_id, paragraph_offset, progress_rate, read_timestamp_ms, source, synced_at)
         VALUES (?, ?, 10, '原章', '12', 4, 0.5, ?, 'local_write', ?)`,
      )
      .bind(bookId, itemId, ts, ts),
  ]);
  const out: any = await handleGetProgress(
    { view: "book", book_id: bookId, force_refresh: true },
    makeCtx({
      usr: {
        progressList: async (kind: string) =>
          kind === "all"
            ? { list: [], json: {}, trace: [] }
            : {
                list: [
                  {
                    book_id: bookId,
                    item_id: nextItemId(),
                    paragraph_id: "2",
                    progress_rate: "0.9",
                    // read_timestamp_ms and read_timestamp both omitted
                  },
                ],
                json: {},
                trace: [],
              },
      },
    }),
  );
  expect(out.items[0]).toMatchObject({
    item_id: itemId,
    paragraph_id: 12,
    read_timestamp_ms: ts,
  });
});

it("P1-2: remote mark add rejects bookmark_id=0 echo without writing mirror", async () => {
  const bookId = nextBookId();
  const itemId = nextItemId();
  const parsed = parseChapterHtml(
    '<p idx="0">足够长的测试原文段落内容供校验占位编号时使用。</p>',
  );
  const readChapter = vi.fn(async () => ({
    title: "测试",
    upstreamVersion: "v1",
    route: "104",
    parsed,
    trace: [],
  }));
  const marksRemote = vi.fn(async () => ({
    json: {
      code: 0,
      data: {
        bookmark_data: [
          {
            bookmark_id: 0,
            book_id: bookId,
            item_id: itemId,
            para_content: "测试",
            bookmark_form_type: 2,
          },
        ],
      },
    },
    trace: [],
  }));
  const itemInfo = vi.fn(async () => ({
    data: [{ item_id: itemId, book_id: bookId, version: "v1" }],
    trace: [],
  }));
  const ctx = makeCtx({ pub: { readChapter, itemInfo }, usr: { marksRemote } });
  await expect(
    handlePutMark(
      {
        scope: "remote",
        action: "upsert",
        kind: "highlight",
        book_id: bookId,
        item_id: itemId,
        para_index: 0,
      },
      ctx,
    ),
  ).rejects.toMatchObject({ code: "REQUEST_FAILED", retryable: false });
  const rows = await tdb
    .prepare(
      "SELECT COUNT(*) AS n FROM tomato_marks WHERE book_id = ? AND origin = 'remote'",
    )
    .bind(bookId)
    .first<{ n: number }>();
  expect(Number(rows?.n)).toBe(0);
});

it("P1-3a: hash match with conflicting item_id or book_id sends zero delete and keeps mirror", async () => {
  const bookId = nextBookId();
  const itemId = nextItemId();
  const bmId = "1885922000000001";
  const markId = remoteMarkLocalId(bookId, bmId);
  await tdb
    .prepare(
      `INSERT INTO tomato_marks (id, origin, kind, book_id, item_id, para_index, quote_text, note_text, tags_json, created_at, updated_at, deleted_at)
       VALUES (?, 'remote', 'highlight', ?, ?, 3, '原句', '', '[]', 1, 1, NULL)`,
    )
    .bind(markId, bookId, itemId)
    .run();

  const cases = [
    // Same bookmark_id hash, wrong item_id on cloud row.
    [
      {
        bookmark_id: bmId,
        book_id: bookId,
        item_id: nextItemId(),
        para_content: "原句",
      },
    ],
    // Same bookmark_id hash, missing item_id on cloud row.
    [{ bookmark_id: bmId, book_id: bookId, item_id: "", para_content: "原句" }],
  ];
  for (const cloudRows of cases) {
    const delSpy = vi.fn();
    const marksRemote = vi.fn(async (kind: string) => {
      if (kind === "delete") return delSpy();
      return {
        json: {
          code: 0,
          data: {
            bookmark_data: cloudRows,
            has_more: false,
            next_offset: cloudRows.length,
          },
        },
        trace: [],
      };
    });
    await expect(
      handlePutMark(
        { scope: "remote", action: "delete", mark_id: markId },
        makeCtx({ usr: { marksRemote } }),
      ),
    ).rejects.toMatchObject({ retryable: false });
    expect(delSpy).not.toHaveBeenCalled();
  }
  const row = await tdb
    .prepare("SELECT deleted_at FROM tomato_marks WHERE id = ?")
    .bind(markId)
    .first<{ deleted_at: number | null }>();
  expect(row?.deleted_at).toBeNull();
});

it("P1-3b: del_count=0 (or missing) after delete leaves D1 mirror and FTS untouched", async () => {
  const bookId = nextBookId();
  const itemId = nextItemId();
  const bmId = "1885923000000001";
  const markId = remoteMarkLocalId(bookId, bmId);
  await tdb
    .prepare(
      `INSERT INTO tomato_marks (id, origin, kind, book_id, item_id, para_index, quote_text, note_text, tags_json, created_at, updated_at, deleted_at)
       VALUES (?, 'remote', 'highlight', ?, ?, 3, '原句内容', '', '[]', 1, 1, NULL)`,
    )
    .bind(markId, bookId, itemId)
    .run();
  const seqRow = await tdb
    .prepare("SELECT seq FROM tomato_marks WHERE id = ?")
    .bind(markId)
    .first<{ seq: number }>();
  await tdb
    .prepare(
      "INSERT INTO tomato_mark_fts (rowid, quote_bi, note_bi, tags_bi) VALUES (?, 'yu ju', '', '')",
    )
    .bind(seqRow!.seq)
    .run();

  const marksRemote = vi.fn(async (kind: string) =>
    kind === "delete"
      ? { json: { code: 0, data: { del_count: 0 } }, trace: ["API-169:0"] }
      : {
          json: {
            code: 0,
            data: {
              bookmark_data: [
                {
                  bookmark_id: bmId,
                  book_id: bookId,
                  item_id: itemId,
                  para_content: "原句内容",
                },
              ],
              has_more: false,
              next_offset: 1,
            },
          },
          trace: [],
        },
  );
  await expect(
    handlePutMark(
      { scope: "remote", action: "delete", mark_id: markId },
      makeCtx({ usr: { marksRemote } }),
    ),
  ).rejects.toMatchObject({ code: "REQUEST_FAILED", retryable: false });

  const row = await tdb
    .prepare("SELECT deleted_at FROM tomato_marks WHERE id = ?")
    .bind(markId)
    .first<{ deleted_at: number | null }>();
  expect(row?.deleted_at).toBeNull();
  const fts = await tdb
    .prepare("SELECT COUNT(*) AS n FROM tomato_mark_fts WHERE rowid = ?")
    .bind(seqRow!.seq)
    .first<{ n: number }>();
  expect(Number(fts?.n)).toBe(1);
});

it("P1-4: missing has_more empty page or bad-row page never clears remote mirror and FTS", async () => {
  const bookId = nextBookId();
  const bmId = "1885924000000001";
  const markId = remoteMarkLocalId(bookId, bmId);
  // Seed via a clean valid sync.
  const seed = vi.fn(async () => ({
    json: {
      code: 0,
      data: {
        bookmark_data: [
          {
            bookmark_id: bmId,
            book_id: bookId,
            item_id: "77",
            para_content: "有效划线原文",
          },
        ],
        has_more: false,
        next_offset: 1,
      },
    },
    trace: [],
  }));
  await handleListMarks(
    { view: "items", origin: "remote", book_id: bookId, force_refresh: true },
    makeCtx({ usr: { marksRemote: seed } }),
  );
  const seqRow = await tdb
    .prepare("SELECT seq FROM tomato_marks WHERE id = ?")
    .bind(markId)
    .first<{ seq: number }>();

  const badPages = [
    { bookmark_data: [] }, // Missing has_more - unknown terminal state.
    { bookmark_data: [{}], has_more: false }, // Bad row missing bookmark_id/item_id.
    {
      bookmark_data: [{ bookmark_id: 0, book_id: bookId, item_id: "77" }],
      has_more: false,
    }, // Zero id bad row.
    {
      bookmark_data: [
        { bookmark_id: bmId, book_id: nextBookId(), item_id: "77" },
      ],
      has_more: false,
    }, // Wrong book ownership.
  ];
  for (const badData of badPages) {
    const marksRemote = vi.fn(async () => ({
      json: { code: 0, data: badData },
      trace: [],
    }));
    const out: any = await handleListMarks(
      { view: "items", origin: "all", book_id: bookId, force_refresh: true },
      makeCtx({ usr: { marksRemote } }),
    );
    expect(out.degraded).toBe(true);
  }
  const row = await tdb
    .prepare("SELECT deleted_at FROM tomato_marks WHERE id = ?")
    .bind(markId)
    .first<{ deleted_at: number | null }>();
  expect(row?.deleted_at).toBeNull();
  const fts = await tdb
    .prepare("SELECT COUNT(*) AS n FROM tomato_mark_fts WHERE rowid = ?")
    .bind(seqRow!.seq)
    .first<{ n: number }>();
  expect(Number(fts?.n)).toBe(1);
});

it("P1-5a: mismatched book_id for known chapter or itemInfo mismatch rejects without any archive save", async () => {
  const realBook = nextBookId();
  const wrongBook = nextBookId();
  const itemId = nextItemId();
  const parsed = parseChapterHtml(
    '<p idx="0">真实章节正文内容足够长用于校验归属隔离。</p>',
  );
  await saveChapterBody(tdb, store, {
    bookId: realBook,
    itemId,
    title: "真实书章节",
    upstreamVersion: "v1",
    sourceRoute: "104",
    parsed,
    now: now(),
  });

  const readChapter = vi.fn();
  const itemInfo = vi.fn();
  const addSpy = vi.fn();
  const ctx = makeCtx({
    pub: { readChapter, itemInfo },
    usr: { marksRemote: addSpy },
  });

  await expect(
    handlePutMark(
      {
        scope: "remote",
        action: "upsert",
        kind: "highlight",
        book_id: wrongBook,
        item_id: itemId,
        para_index: 0,
        quote_text: "真实章节",
      },
      ctx,
    ),
  ).rejects.toBeInstanceOf(TomatoInputError);
  expect(readChapter).not.toHaveBeenCalled();
  expect(itemInfo).not.toHaveBeenCalled();
  expect(addSpy).not.toHaveBeenCalled();

  // Unseen chapter whose itemInfo reports a different book_id is also rejected before readChapter/save.
  const unseenItem = nextItemId();
  itemInfo.mockResolvedValueOnce({
    data: [{ item_id: unseenItem, book_id: nextBookId(), version: "v9" }],
    trace: [],
  });
  await expect(
    handlePutMark(
      {
        scope: "remote",
        action: "upsert",
        kind: "highlight",
        book_id: realBook,
        item_id: unseenItem,
        para_index: 0,
      },
      ctx,
    ),
  ).rejects.toBeInstanceOf(TomatoInputError);
  expect(readChapter).not.toHaveBeenCalled();

  const chRow = await tdb
    .prepare("SELECT book_id FROM tomato_chapters WHERE item_id = ?")
    .bind(itemId)
    .first<{ book_id: string }>();
  expect(chRow?.book_id).toBe(realBook);
  const unseenRow = await tdb
    .prepare("SELECT book_id FROM tomato_chapters WHERE item_id = ?")
    .bind(unseenItem)
    .first<{ book_id: string }>();
  expect(unseenRow).toBeNull();
});

it("P1-5b: body_source_version lagging upstream_version refetches body before locating and sets matching item_version", async () => {
  const bookId = nextBookId();
  const itemId = nextItemId();
  const v1Parsed = parseChapterHtml(
    '<p idx="3">旧版内容句子甲在这里供定位使用。</p>',
  );
  await saveChapterBody(tdb, store, {
    bookId,
    itemId,
    title: "版本测试章",
    upstreamVersion: "v1",
    sourceRoute: "104",
    parsed: v1Parsed,
    now: now() - 10_000,
  });
  // Directory advanced to v2 while archived body still v1.
  await tdb
    .prepare(
      "UPDATE tomato_chapters SET upstream_version = 'v2', body_source_version = 'v1' WHERE item_id = ?",
    )
    .bind(itemId)
    .run();

  const v2Parsed = parseChapterHtml(
    '<p idx="3">新版内容句子乙已经替换原文。</p>',
  );
  const readChapter = vi.fn(async () => ({
    title: "版本测试章",
    upstreamVersion: "v2",
    route: "104",
    parsed: v2Parsed,
    trace: ["API-104:0"],
  }));
  const cloudEntry: any[] = [];
  const marksRemote = vi.fn(async (kind: string, opts: any) => {
    if (kind === "add") {
      const rows = opts.entries.map((e: any) => ({
        ...e,
        bookmark_id: "1885925000000001",
      }));
      cloudEntry.push(...rows);
      return { json: { code: 0, data: { bookmark_data: rows } }, trace: [] };
    }
    return {
      json: { code: 0, data: { bookmark_data: [], has_more: false } },
      trace: [],
    };
  });
  const ctx = makeCtx({ pub: { readChapter }, usr: { marksRemote } });

  const out: any = await handlePutMark(
    {
      scope: "remote",
      action: "upsert",
      kind: "highlight",
      book_id: bookId,
      item_id: itemId,
      para_index: 3,
      quote_text: "新版内容句子乙",
    },
    ctx,
  );
  expect(readChapter).toHaveBeenCalledTimes(1);
  expect(cloudEntry[0].para_content).toBe("新版内容句子乙");
  expect(cloudEntry[0].item_version).toBe("v2");
  expect(out.mark).toBeTruthy();

  const chRow = await tdb
    .prepare(
      "SELECT body_source_version FROM tomato_chapters WHERE item_id = ?",
    )
    .bind(itemId)
    .first<{ body_source_version: string }>();
  expect(chRow?.body_source_version).toBe("v2");
});

it("P1-1d: same-timestamp cross-chapter low-precision record never overwrites precise progress", async () => {
  const bookId = nextBookId();
  const itemA = nextItemId();
  const itemB = nextItemId();
  const ts = now() - 15_000;
  await tdb.batch([
    tdb
      .prepare(
        "INSERT INTO tomato_books (book_id, title, created_at, updated_at) VALUES (?, '同刻跨章书', 1, 1)",
      )
      .bind(bookId),
    tdb
      .prepare(
        `INSERT INTO tomato_progress (book_id, item_id, chapter_order, chapter_title, paragraph_id, paragraph_offset, progress_rate, read_timestamp_ms, source, synced_at)
         VALUES (?, ?, 10, 'A章', '99', 11, 0.5, ?, 'upstream', ?)`,
      )
      .bind(bookId, itemA, ts, ts),
  ]);
  const out: any = await handleGetProgress(
    { view: "book", book_id: bookId, force_refresh: true },
    makeCtx({
      usr: {
        progressList: async (kind: string) =>
          kind === "all"
            ? { list: [], json: {}, trace: [] }
            : {
                list: [
                  {
                    book_id: bookId,
                    item_id: itemB,
                    paragraph_id: "",
                    progress_rate: "0.6",
                    read_timestamp_ms: String(ts),
                  },
                ],
                json: {},
                trace: [],
              },
      },
    }),
  );
  expect(out.items[0]).toMatchObject({
    item_id: itemA,
    paragraph_id: 99,
    paragraph_offset: 11,
    precision: "paragraph",
    read_timestamp_ms: ts,
  });
});
