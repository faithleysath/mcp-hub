import { migrate } from "../migrations";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { readFileSync } from "node:fs";
import { compatibility } from "./harness";
import { TomatoProtocolEngine } from "../../servers/tomato-novel/protocol/engine";
import {
  parseChapterHtml,
  type RuntimeDevice,
} from "../../servers/tomato-novel/protocol/device";
import { gzipBytes } from "../../servers/tomato-novel/protocol/crypto";
import type {
  HttpTransport,
  TransportResponse,
} from "../../servers/tomato-novel/protocol/transport";
import type { LaneRuntimePorts } from "../../servers/tomato-novel/protocol/lanes";
import type {
  LibraryBlobStore,
  TomatoToolContext,
} from "../../servers/tomato-novel/ports";
import {
  readStoredChapter,
  saveChapterBody,
  syncDirectoryRows,
} from "../../servers/tomato-novel/storage/library-store";
import { searchLibraryIndex } from "../../servers/tomato-novel/search/query";
import {
  handleDiscoverCatalog,
  handleSearchBooks,
} from "../../servers/tomato-novel/tools/public/search-catalog";
import {
  handleGetBook,
  handleGetDirectory,
  handleSearchBookText,
} from "../../servers/tomato-novel/tools/public/book-chapter";
import { handleListCommunity } from "../../servers/tomato-novel/tools/public/community-read";
import {
  handleGetProgress,
  handlePutProgress,
} from "../../servers/tomato-novel/tools/user/progress";
import { handleListMarks } from "../../servers/tomato-novel/tools/user/marks-messages";
import { handleManageLibrary } from "../../servers/tomato-novel/tools/local-handlers";

function fixture(name: string): any {
  return JSON.parse(readFileSync(`tests/fixtures/tomato/${name}.json`, "utf8"));
}

function jsonRes(body: unknown, headers: Record<string, string> = {}) {
  const text = JSON.stringify(body);
  const bytes = new TextEncoder().encode(text);
  const h = new Headers({
    "content-type": "application/json",
    ...headers,
  });
  return {
    status: 200,
    headers: h,
    setCookies: [] as string[],
    body: bytes,
    json: () => JSON.parse(text),
    text: () => text,
  } satisfies TransportResponse;
}

const DEV: RuntimeDevice = {
  device_id: "7123456789012345678",
  install_id: "8123456789012345678",
  cdid: "11111111-2222-3333-4444-555555555555",
  openudid: "0123456789abcdef",
  channel: "xiaomi_1967_64",
  version_code: "72432",
  version_name: "7.2.4.32",
  device_type: "25053RT47C",
  device_brand: "Redmi",
  os_api: "36",
  os_version: "16",
  resolution: "1280*2620",
  dpi: "520",
  keyBytes: new Uint8Array(16).fill(7),
  keyver: 0,
};

type Call = {
  url: string;
  method: string;
  headers: Record<string, string>;
  bodyText: string;
};

function makeEngine(handler: (c: Call) => TransportResponse) {
  const calls: Call[] = [];
  const transport: HttpTransport = {
    async send(req) {
      const call: Call = {
        url: req.url,
        method: req.method,
        headers: req.headers,
        bodyText: req.body ? new TextDecoder().decode(req.body) : "",
      };
      calls.push(call);
      return handler(call);
    },
  };
  const ports: LaneRuntimePorts = {
    transport,
    getDevice: async (kind) =>
      kind === "j3"
        ? {
            ...DEV,
            version_code: "61732",
            version_name: "6.1.7.32",
            device_type: "23127PN0CC",
          }
        : DEV,
    getUserSession: async () => ({
      status: "active",
      jar: { sessionid: "synthetic-test-cookie" },
      epoch: 1,
    }),
  };
  return {
    engine: new TomatoProtocolEngine(ports, AbortSignal.timeout(30_000)),
    calls,
  };
}

function withIds(f: any, prefix: string): any {
  const clone = structuredClone(f);
  const arr =
    clone.data?.data_list ??
    clone.data?.reply_list ??
    clone.data?.comment ??
    clone.data?.comments ??
    [];
  arr.forEach((w: any, i: number) => {
    if (w.comment) w.comment.comment_id = `${prefix}${i}`;
    if (w.reply_id) w.reply_id = `${prefix}r${i}`;
  });
  return clone;
}

let mf: Miniflare;
let tdb: D1Database;
const r2Mem = new Map<string, Uint8Array>();
let store: LibraryBlobStore;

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

afterAll(async () => {
  await mf?.dispose();
});

function makeCtx(
  engine: ReturnType<typeof makeEngine>["engine"],
  now = Date.now(),
) {
  const ctx: TomatoToolContext = {
    db: tdb,
    library: store,
    api: { pub: engine.pub, usr: engine.usr },
    signal: AbortSignal.timeout(30_000),
    now: () => now,
    wakeArchive: async () => {},
  };
  return ctx;
}

describe("community golden contracts through real engine and handlers", () => {
  it("book_reviews p1/p2 via cursor with numeric author_user_id and 0 overlap", async () => {
    const f1 = fixture("book_reviews_105");
    f1.data.data_list = f1.data.data_list.slice(0, 2);
    f1.data.common_list_info.cursor = '{"offset":2}';
    const f2 = withIds(f1, "77700000000000000");
    f2.data.common_list_info.cursor = '{"offset":4}';
    const { engine } = makeEngine((c) => {
      if (c.url.includes("/novel/commentapi/comment/list/")) {
        const body = JSON.parse(c.bodyText);
        return jsonRes(body.cursor === '{"offset":2}' ? f2 : f1);
      }
      return jsonRes({ code: 0, data: {} });
    });
    const ctx = makeCtx(engine);
    const p1: any = await handleListCommunity(
      { kind: "book_reviews", book_id: "6982529841564224526", limit: 2 },
      ctx,
    );
    expect(p1.comments).toHaveLength(2);
    expect(p1.has_more).toBe(true);
    expect(p1.next_cursor).toBeTruthy();
    expect(p1.comments.every((x: any) => /^\d+$/.test(x.author_user_id))).toBe(
      true,
    );
    const p2: any = await handleListCommunity(
      {
        kind: "book_reviews",
        book_id: "6982529841564224526",
        limit: 2,
        cursor: p1.next_cursor,
      },
      ctx,
    );
    expect(p2.comments).toHaveLength(2);
    expect(p2.degraded).toBe(false);
    const overlap = p2.comments.filter((x: any) =>
      p1.comments.some((y: any) => y.comment_id === x.comment_id),
    );
    expect(overlap).toHaveLength(0);
  });

  it("para_comments auto-resolves missing item_version via itemInfo and pages by cursor", async () => {
    const ver83 =
      "c63f0e6195259adec926ae3209291854_1_1099f2b8324de5f-3fbc6c682cbeca071b7db0138448befa";
    const f1 = fixture("para_comments_111");
    const f2 = withIds(f1, "77800000000000000");
    f2.data.common_list_info.cursor = "20";
    const seenBodies: any[] = [];
    const { engine } = makeEngine((c) => {
      if (c.url.includes("/directory/all_infos/v"))
        return jsonRes({
          code: 0,
          data: [
            {
              item_id: "6982735801973113351",
              book_id: "6982529841564224526",
              title: "第1章",
              version: ver83,
              order: "3",
            },
          ],
        });
      if (c.url.includes("/novel/commentapi/comment/list/")) {
        const body = JSON.parse(c.bodyText);
        seenBodies.push(body);
        if (!body.business_param.item_version)
          return jsonRes({ code: 103001, message: "参数错误" });
        return jsonRes(body.cursor === "10" ? f2 : f1);
      }
      return jsonRes({ code: 0 });
    });
    const ctx = makeCtx(engine);
    const p1: any = await handleListCommunity(
      {
        kind: "para_comments",
        book_id: "6982529841564224526",
        item_id: "6982735801973113351",
        para_index: 0,
        limit: 2,
      },
      ctx,
    );
    expect(p1.degraded).toBe(false);
    expect(p1.comments).toHaveLength(2);
    expect(p1.comments[0].author_user_id).toMatch(/^\d+$/);
    expect(seenBodies[0].business_param.item_version).toBe(ver83);

    // Also verify an explicit 83-char hyphenated version passes schema contract.
    const p2: any = await handleListCommunity(
      {
        kind: "para_comments",
        book_id: "6982529841564224526",
        item_id: "6982735801973113351",
        para_index: 0,
        limit: 2,
        item_version: ver83,
        cursor: p1.next_cursor ?? undefined,
      },
      ctx,
    );
    expect(p2.comments).toHaveLength(2);
    expect(p2.comments[0].comment_id).not.toBe(p1.comments[0].comment_id);
  });

  it("supports chapter reply space, chapter comment author names, excerpts/topics and honest empty lists", async () => {
    const replyFixture = fixture("replies_113");
    let replyBody: any = null;
    const { engine } = makeEngine((c) => {
      if (c.url.includes("/reply/list/")) {
        replyBody = JSON.parse(c.bodyText);
        return jsonRes(replyFixture);
      }
      if (c.url.includes("/novel_comment/item/"))
        return jsonRes(fixture("chapter_comments_109"));
      if (c.url.includes("/excerpt/list/v"))
        return jsonRes({
          code: 0,
          data: { excerpt_data: [], has_more: false, count: 0, next_offset: 0 },
        });
      if (c.url.includes("/circle/topic/"))
        return jsonRes(fixture("circle_topics_116_user_only"));
      if (c.url.includes("/item/bullet/comment/"))
        return jsonRes({
          code: 0,
          data: { comments: [], has_more: false, next_offset: 0, count: 0 },
        });
      return jsonRes({ code: 0 });
    });
    const ctx = makeCtx(engine);

    const reps: any = await handleListCommunity(
      {
        kind: "replies",
        book_id: "6982529841564224526",
        comment_id: "6982750135201760035",
        reply_space: "chapter",
        limit: 2,
      },
      ctx,
    );
    expect(replyBody.comment_type).toBe(3);
    expect(replyBody.comment_source).toBe(501);
    expect(reps.comments).toHaveLength(2);
    expect(reps.comments[0].text.length).toBeGreaterThan(0);
    expect(reps.total).toBe(47);

    const cc: any = await handleListCommunity(
      {
        kind: "chapter_comments",
        book_id: "6982529841564224526",
        item_id: "6982735801973113351",
        limit: 2,
      },
      ctx,
    );
    expect(cc.comments).toHaveLength(2);
    expect(cc.comments.every((x: any) => x.author_name.length > 0)).toBe(true);
    expect(cc.total).toBe(675);

    const ex: any = await handleListCommunity(
      { kind: "excerpts", book_id: "7422707296066604094", limit: 10 },
      ctx,
    );
    expect(ex.highlights).toEqual([]);
    expect(ex.degraded).toBe(false);
    expect(ex.has_more).toBe(false);

    const topics: any = await handleListCommunity(
      { kind: "circle_topics", book_id: "7422707296066604094", limit: 10 },
      ctx,
    );
    expect(topics.topics).toHaveLength(2);
    expect(topics.degraded).toBe(false);
    expect(topics.has_more).toBe(false);

    const bu: any = await handleListCommunity(
      {
        kind: "bullet_comments",
        item_id: "6982735801973113351",
        book_id: "6982529841564224526",
      },
      ctx,
    );
    expect(bu.comments).toEqual([]);
    expect(bu.degraded).toBe(false);

    // Parser-drift guard: upstream claims items exist, but text fields are missing -> degraded.
    const driftEngine = makeEngine(() =>
      jsonRes({
        code: 0,
        data: { data_list: [{ comment: { comment_id: "9", common: {} } }] },
      }),
    );
    const drift: any = await handleListCommunity(
      {
        kind: "book_reviews",
        book_id: "6982529841564224526",
        limit: 10,
        force_refresh: true,
      },
      makeCtx(driftEngine.engine),
    );
    expect(drift.degraded).toBe(true);
  });

  it("falls back to API-114 highlights with para_index when API-115 returns CF empty shell", async () => {
    const urls: string[] = [];
    const { engine } = makeEngine((c) => {
      urls.push(c.url);
      if (c.url.includes("/excerpt/list/v"))
        return jsonRes({
          code: 0,
          data: {
            excerpt_data: [],
            excerpt_type: 0,
            has_more: false,
            count: 0,
            next_offset: 0,
          },
        });
      if (c.url.includes("/reading/reader/book/highlight/v:version/"))
        return jsonRes(fixture("highlights_114"));
      return jsonRes({ code: 0 });
    });
    const ctx = makeCtx(engine);
    const ex: any = await handleListCommunity(
      {
        kind: "excerpts",
        book_id: "6569998018232192008",
        limit: 2,
        force_refresh: true,
      },
      ctx,
    );
    expect(urls.some((u) => u.includes("/excerpt/list/v"))).toBe(true);
    expect(
      urls.some((u) =>
        u.startsWith(
          "https://reading.snssdk.com/reading/reader/book/highlight/v:version/",
        ),
      ),
    ).toBe(true);
    expect(ex.highlights).toHaveLength(2);
    expect(ex.returned).toBe(2);
    expect(ex.degraded).toBe(false);
    expect(ex.has_more).toBe(false);
    for (const h of ex.highlights) {
      expect(h.text.length).toBeGreaterThan(0);
      expect(Number.isInteger(h.para_index)).toBe(true);
    }

    urls.length = 0;
    const { engine: engine2 } = makeEngine((c) => {
      urls.push(c.url);
      if (c.url.includes("/excerpt/list/v"))
        return jsonRes(fixture("excerpts_115"));
      if (c.url.includes("/highlight/"))
        return jsonRes(fixture("highlights_114"));
      return jsonRes({ code: 0 });
    });
    const ex2: any = await handleListCommunity(
      { kind: "excerpts", book_id: "6982529841564224526", limit: 10 },
      makeCtx(engine2),
    );
    expect(ex2.highlights.length).toBeGreaterThanOrEqual(2);
    expect(ex2.highlights[0].para_index).toBe(60);
    expect(urls.some((u) => u.includes("/highlight/"))).toBe(false);
  });

  it("parses API-117 data.comment and API-112 comments from signed maicy responses", async () => {
    const chFx = fixture("chapter_comments_109");
    const chItem = (chFx.data?.data_list ??
      chFx.data?.comments ??
      chFx.data?.comment)[0];
    const bFx = fixture("bullet_comments_112");
    const bItem = (bFx.data?.comments ??
      bFx.data?.data_list ??
      bFx.data?.comment)[0];
    const { engine, calls } = makeEngine((c) => {
      if (c.url.includes("/circle/comment/"))
        return jsonRes({
          code: 0,
          data: { comment: [chItem], count: 1, has_more: false },
        });
      if (c.url.includes("/item/bullet/comment/"))
        return jsonRes({
          code: 0,
          data: { comments: [bItem], count: 1, has_more: false },
        });
      return jsonRes({ code: 0 });
    });
    const ctx = makeCtx(engine);
    const circle: any = await handleListCommunity(
      {
        kind: "circle_comments",
        book_id: "7422707296066604094",
        limit: 10,
        force_refresh: true,
      },
      ctx,
    );
    const bullet: any = await handleListCommunity(
      {
        kind: "bullet_comments",
        item_id: "6570539845003805197",
        limit: 10,
        force_refresh: true,
      },
      ctx,
    );
    expect(circle.returned).toBe(1);
    expect(circle.degraded).toBe(false);
    expect(circle.comments[0].text.length).toBeGreaterThan(0);
    expect(bullet.returned).toBe(1);
    expect(bullet.degraded).toBe(false);
    expect(bullet.comments[0].text.length).toBeGreaterThan(0);
    expect(calls).toHaveLength(2);
    for (const c of calls) {
      expect(new URL(c.url).hostname).toBe(
        "api5-normal-sinfonlineb.fqnovel.com",
      );
      expect(c.headers["x-argus"]).toBeTruthy();
    }
  });
});

describe("search, short_story, related and item_info contracts", () => {
  it("falls back from CF-style empty tab5 skeleton to J3 tab5 and filters by target tab", async () => {
    const fTab5 = fixture("search_070_tab5");
    const j3UrlCheck: string[] = [];
    const { engine, calls } = makeEngine((c) => {
      if (c.url.includes("/search/tab/v")) {
        if (c.headers["x-gorgon"]) {
          j3UrlCheck.push(c.url);
          return jsonRes(fTab5);
        }
        return jsonRes({
          code: 0,
          message: "SUCCESS",
          search_tabs: [
            { tab_type: 1, title: "综合", data: null },
            { tab_type: 4, title: "其他", data: null },
          ],
        });
      }
      if (c.url.includes("/search/rank_list/")) {
        const f = fixture("search_072_hot");
        const tags = f.data[0].search_tag_data;
        return jsonRes({
          code: 0,
          data: [
            {
              search_tag_data: Array.from({ length: 50 }, (_, i) => ({
                ...tags[i % tags.length],
                tag_title: `词${i + 1}`,
              })),
            },
          ],
        });
      }
      return jsonRes({ code: 0 });
    });
    const ctx = makeCtx(engine);

    const ft: any = await handleSearchBooks(
      { mode: "search", tab: "fulltext", query: "剑来", offset: 0, limit: 10 },
      ctx,
    );
    expect(ft.books).toHaveLength(3);
    expect(ft.books[0].use_recommend).toBe(true);
    expect(ft.has_more).toBeNull();
    expect(ft.degraded).toBe(false);
    expect(j3UrlCheck).toHaveLength(1);
    expect(j3UrlCheck[0]).toContain("tab_type=5");
    expect(calls.some((c) => c.headers["x-gorgon"])).toBe(true);

    const hot: any = await handleSearchBooks({ mode: "hot", limit: 50 }, ctx);
    expect(hot.hot_terms).toHaveLength(50);
    expect(hot.hot_terms[0].heat).toBeGreaterThan(0);
    expect(hot.degraded).toBe(false);
  });

  it("respects the selected tab's explicit end before passback or page length", async () => {
    const tab = {
      tab_type: 3,
      has_more: false as boolean | undefined,
      passback: "next",
      data: [
        {
          use_recommend: false,
          book_data: [{ book_id: "123", book_name: "test" }],
        },
      ],
    };
    const { engine } = makeEngine(() =>
      jsonRes({ code: 0, search_tabs: [{ tab_type: 1, has_more: true }, tab] }),
    );
    const ctx = makeCtx(engine);
    const read = () =>
      handleSearchBooks(
        { mode: "search", query: "test", limit: 1, force_refresh: true },
        ctx,
      );
    expect(await read()).toMatchObject({
      has_more: false,
      next_offset: null,
      books: [{ use_recommend: false }],
    });
    tab.has_more = undefined;
    expect(await read()).toMatchObject({ has_more: true, next_offset: 1 });
  });
  it("parses short_story html_content and marks true skeleton as degraded", async () => {
    const f = fixture("short_story_102");
    let empty = false;
    const { engine } = makeEngine(() =>
      jsonRes({
        code: 0,
        data: empty
          ? {
              content: '{"materials":[],"skeleton":{"data":"","type":""}}',
              html_content: "",
            }
          : f,
      }),
    );
    const ctx = makeCtx(engine);
    const r: any = await handleGetBook(
      {
        view: "short_story",
        post_id: "7720903866568708889",
        force_refresh: true,
      },
      ctx,
    );
    expect(r.short_story.text.length).toBeGreaterThan(500);
    expect(r.short_story.text).not.toContain('"skeleton"');
    expect(r.degraded).toBe(false);

    empty = true;
    const keep: any = await handleGetBook(
      {
        view: "short_story",
        post_id: "7720903866568708889",
        force_refresh: true,
      },
      ctx,
    );
    expect(keep.degraded).toBe(true);
    expect(keep.stale).toBe(true);
    expect(keep.short_story.text.length).toBeGreaterThan(500);

    const bad: any = await handleGetBook(
      {
        view: "short_story",
        post_id: "7714235799482635033",
        force_refresh: true,
      },
      ctx,
    );
    expect(bad.short_story.text).toBe("");
    expect(bad.degraded).toBe(true);
  });

  it("pages related from fixed book_num=20 pool with 0 overlap and honest has_more", async () => {
    const cards = Array.from({ length: 20 }, (_, i) => ({
      book_id: String(7000000000000000000n + BigInt(i)),
      book_name: `相似书${i}`,
      author: "作者",
    }));
    const seenUrls: string[] = [];
    const { engine } = makeEngine((c) => {
      seenUrls.push(c.url);
      return jsonRes({ code: 0, data: cards, has_more: true, next_offset: 20 });
    });
    const ctx = makeCtx(engine);
    const p1: any = await handleGetBook(
      { view: "related", book_id: "7422707296066604094", offset: 0, limit: 5 },
      ctx,
    );
    const p2: any = await handleGetBook(
      { view: "related", book_id: "7422707296066604094", offset: 5, limit: 5 },
      ctx,
    );
    const p4: any = await handleGetBook(
      { view: "related", book_id: "7422707296066604094", offset: 15, limit: 5 },
      ctx,
    );
    expect(seenUrls[0]).toContain("book_num=20");
    expect(p1.related_books).toHaveLength(5);
    expect(p1.has_more).toBe(true);
    expect(p1.next_offset).toBe(5);
    expect(p2.has_more).toBe(true);
    expect(p4.has_more).toBe(false);
    expect(p4.next_offset).toBeNull();
    expect(
      p2.related_books.filter((x: any) =>
        p1.related_books.some((y: any) => y.book_id === x.book_id),
      ),
    ).toHaveLength(0);
  });

  it("merges search_high_light snippets across windows with local slice and 0 overlap", async () => {
    const baseItem = fixture("search_book_text_101").data.search_result[0];
    const chapters = Array.from({ length: 6 }, (_, i) => ({
      ...structuredClone(baseItem),
      item_id: String(7422904810468295190n + BigInt(i)),
      chapter_title: `第${i + 1}章`,
      content: "",
      search_high_light: [
        { text: `第${i}章的第一处昆仑山脉片段` },
        { text: `第${i}章的第二处昆仑山脉片段` },
      ],
    }));
    const windows: Record<string, any> = {
      "0": { items: chapters.slice(0, 3), nextOffset: 2, has_more: 4 },
      "2": { items: chapters.slice(2, 5), nextOffset: 4, has_more: 2 },
      "4": { items: chapters.slice(4, 6), nextOffset: 6, has_more: 0 },
    };
    const { engine } = makeEngine((c) => {
      const u = new URL(c.url);
      const off = u.searchParams.get("nextOffset") || "0";
      const w = windows[off] ?? windows["4"]!;
      return jsonRes({
        code: 0,
        data: {
          total: 12,
          has_more: w.has_more,
          nextOffset: w.nextOffset,
          search_result: w.items,
        },
      });
    });
    const ctx = makeCtx(engine);
    const p1: any = await handleSearchBookText(
      {
        book_id: "7422707296066604094",
        query: "昆仑山脉",
        offset: 0,
        limit: 4,
      },
      ctx,
    );
    const p2: any = await handleSearchBookText(
      {
        book_id: "7422707296066604094",
        query: "昆仑山脉",
        offset: 4,
        limit: 4,
      },
      ctx,
    );
    expect(p1.source).toBe("upstream");
    expect(p1.returned).toBe(4);
    expect(p1.items.every((x: any) => x.snippet.includes("昆仑山脉"))).toBe(
      true,
    );
    expect(p1.items[0].snippet).toContain(" / ");
    expect(p1.has_more).toBe(true);
    expect(p1.next_offset).toBe(4);
    expect(p2.returned).toBe(2);
    expect(p2.has_more).toBe(false);
    expect(
      p2.items.filter((x: any) =>
        p1.items.some((y: any) => y.item_id === x.item_id),
      ),
    ).toHaveLength(0);

    // Non-force second call must hit the snapshot stored by fixed logic.
    const cached: any = await handleSearchBookText(
      {
        book_id: "7422707296066604094",
        query: "昆仑山脉",
        offset: 0,
        limit: 4,
      },
      ctx,
    );
    expect(cached.freshness.cached).toBe(true);
    expect(cached.source).toBe("local_d1");
    expect(cached.items[0].snippet.length).toBeGreaterThan(0);
  });

  it("aligns item_info order to local chapter_order and enforces rank cell_id guidance", async () => {
    const bid = "6982529841564224526";
    const dirBid = "6982529841564224001";
    await syncDirectoryRows(
      tdb,
      dirBid,
      [0, 1, 2].map((i) => ({
        item_id: String(6982735801973113351n + BigInt(i)),
        title: `第${i + 1}章`,
        order: i,
        volume_name: "",
        version: "v1",
      })),
      "md5",
      Date.now(),
    );
    await tdb
      .prepare(
        "UPDATE tomato_chapters SET active_r2_key = 'k1' WHERE item_id = ?",
      )
      .bind("6982735801973113351")
      .run();
    const { engine } = makeEngine(() =>
      jsonRes({
        code: 0,
        data: [3, 4, 5].map((o, i) => ({
          item_id: String(6982735801973113351n + BigInt(i)),
          book_id: bid,
          title: `第${i + 1}章`,
          order: String(o),
          version: "v1",
        })),
      }),
    );
    const ctx = makeCtx(engine);
    const r: any = await handleGetDirectory(
      {
        mode: "item_info",
        item_ids: [
          "6982735801973113351",
          "6982735801973113352",
          "6982735801973113353",
        ],
        book_id: dirBid,
      },
      ctx,
    );
    expect(r.chapters.map((c: any) => c.order)).toEqual([0, 1, 2]);
    expect(r.chapters.map((c: any) => c.archived)).toEqual([
      true,
      false,
      false,
    ]);

    await expect(
      handleDiscoverCatalog({ mode: "rank" }, ctx),
    ).rejects.toMatchObject({ code: "INVALID_ARGUMENTS" });
    await expect(handleDiscoverCatalog({ mode: "rank" }, ctx)).rejects.toThrow(
      /mall/,
    );
  });
});

describe("progress, marks, FTS backfill and R2 v2 contracts", () => {
  it("sends start_element_offset on upload and returns integer/null paragraph_id", async () => {
    const { engine, calls } = makeEngine(() =>
      jsonRes({ code: 0, message: "SUCCESS", data: {} }),
    );
    const ctx = makeCtx(engine, Date.now());
    const up = await engine.usr.progressUpload({
      book_id: "7661298205925051417",
      item_id: "7661298209951597081",
      paragraph_id: 5,
      progress_rate: 0.1,
      paragraph_offset: 2,
      read_timestamp_ms: Date.now(),
    });
    expect(up.json.code).toBe(0);
    const body = JSON.parse(
      calls.find((c) => c.url.includes("/read_progress/upload/v"))!.bodyText,
    );
    expect(body.books[0].paragraph_offset).toBe(2);
    expect(body.books[0].progress_pos_info_v2.start_element_offset).toBe(2);

    const bid = "7661298205925051417";
    await tdb
      .prepare(
        "INSERT INTO tomato_books (book_id, title, created_at, updated_at) VALUES (?, 't', 1, 1) ON CONFLICT(book_id) DO NOTHING",
      )
      .bind(bid)
      .run();
    for (const [i, pid] of ["17", "10000", ""].entries()) {
      const b = `${bid.slice(0, -2)}${String(i).padStart(2, "0")}`;
      await tdb
        .prepare(
          "INSERT INTO tomato_books (book_id, title, created_at, updated_at) VALUES (?, 't', 1, 1) ON CONFLICT(book_id) DO NOTHING",
        )
        .bind(b)
        .run();
      await tdb
        .prepare(
          "INSERT INTO tomato_progress (book_id, item_id, paragraph_id, read_timestamp_ms, source, synced_at) VALUES (?, 'it', ?, ?, 'upstream', ?) ON CONFLICT(book_id) DO UPDATE SET paragraph_id=excluded.paragraph_id, read_timestamp_ms=excluded.read_timestamp_ms",
        )
        .bind(b, pid, 1000 - i, Date.now())
        .run();
    }
    await tdb
      .prepare(
        "UPDATE tomato_app_state SET progress_fetched_at = ? WHERE id = 1",
      )
      .bind(Date.now())
      .run();
    const res: any = await handleGetProgress({ view: "all", limit: 10 }, ctx);
    const vals = res.items.map((x: any) => x.paragraph_id);
    expect(vals).toEqual([17, 10000, null]);

    const pp: any = await handlePutProgress(
      {
        book_id: bid,
        item_id: "7661298209951597081",
        paragraph_id: 2,
        paragraph_offset: 2,
      },
      ctx,
    );
    expect(pp.paragraph_id).toBe(2);
  });

  it("merges API-144 bookmark_num into remote_bookmarks", async () => {
    const { engine } = makeEngine(() => jsonRes({}));
    const ctx = makeCtx(engine);
    ctx.api = {
      ...ctx.api,
      usr: {
        marksRemote: async () => ({
          json: {
            code: 0,
            data: {
              personal_bookmark_data: [
                {
                  data: {
                    book_id: "7650499837250522137",
                    book_name: "书签书甲",
                  },
                  underline_num: 0,
                  bookmark_num: 1,
                  notes_num: "3",
                },
              ],
            },
          },
          trace: [],
        }),
      } as any,
    };
    const r: any = await handleListMarks(
      { view: "books", origin: "remote", force_refresh: true },
      ctx,
    );
    expect(r.books).toHaveLength(1);
    expect(r.books[0].remote_bookmarks).toBe(1);
    expect(r.books[0].remote_notes).toBe(3);
    expect(r.books[0].remote_highlights).toBe(0);
  });

  it("start_archive backfills pre-cached unindexed bodies and coverage message is exact", async () => {
    const bid = "6990000000000000998";
    const items = [0, 1].map((i) => ({
      item_id: `699000000000000000${i}`,
      title: `第${i + 1}章`,
      order: i,
      volume_name: "",
      version: "v1",
    }));
    await syncDirectoryRows(tdb, bid, items, "md5", Date.now());
    await tdb
      .prepare(
        "INSERT OR IGNORE INTO tomato_books (book_id, title, fulltext_indexed, created_at, updated_at) VALUES (?, '测试书', 0, 1, 1)",
      )
      .bind(bid)
      .run();
    await tdb
      .prepare("UPDATE tomato_books SET fulltext_indexed = 0 WHERE book_id = ?")
      .bind(bid)
      .run();
    await saveChapterBody(tdb, store, {
      bookId: bid,
      itemId: items[0]!.item_id,
      title: "第1章",
      upstreamVersion: "v1",
      sourceRoute: "104",
      parsed: parseChapterHtml('<p idx="0">这里有独特词玄冥钥匙</p>'),
      now: Date.now(),
    });
    const pre = await tdb
      .prepare(
        "SELECT body_indexed_hash FROM tomato_chapters WHERE item_id = ?",
      )
      .bind(items[0]!.item_id)
      .first<{ body_indexed_hash: string | null }>();
    expect(pre?.body_indexed_hash).toBeNull();

    const { engine } = makeEngine(() => jsonRes({ code: 0 }));
    await handleManageLibrary(
      {
        action: "start_archive",
        book_id: bid,
        start_order: 0,
        end_order: 1,
        build_fulltext_index: true,
      },
      makeCtx(engine),
    );
    const post = await tdb
      .prepare(
        "SELECT body_indexed_hash FROM tomato_chapters WHERE item_id = ?",
      )
      .bind(items[0]!.item_id)
      .first<{ body_indexed_hash: string | null }>();
    expect(post?.body_indexed_hash).toBeTruthy();

    const sr = await searchLibraryIndex({
      db: tdb,
      library: store,
      query: "玄冥钥匙",
      scope: "bodies",
      book_id: bid,
      offset: 0,
      limit: 10,
      now: Date.now(),
    });
    expect(sr.items).toHaveLength(1);
    expect(sr.message).toBeNull();
  });

  it("treats legacy v1 R2 bodies as cache miss and refreshes them on enable_fulltext_index", async () => {
    const bid = "6982529841564224526";
    const itemId = "6990000000000000999";
    const legacyKey = `tomato/chapters/${bid}/${itemId}/${"b".repeat(64)}.json.gz`;
    const legacyPayload = {
      v: 1,
      book_id: bid,
      item_id: itemId,
      title: "旧章",
      upstream_version: "v1",
      source_route: "155",
      fetched_at: new Date().toISOString(),
      paragraphs: [{ idx: 0, text: "&#34;旧实体残留词&#34;" }],
      images: [],
      char_count: 12,
    };
    await store.put(
      legacyKey,
      gzipBytes(new TextEncoder().encode(JSON.stringify(legacyPayload))),
    );
    expect(await readStoredChapter(store, legacyKey)).toBeNull();

    await tdb
      .prepare(
        "INSERT OR IGNORE INTO tomato_books (book_id, title, created_at, updated_at) VALUES (?, '测试书2', 1, 1)",
      )
      .bind(bid)
      .run();
    await tdb
      .prepare(
        "INSERT INTO tomato_chapters (book_id, item_id, chapter_order, title, upstream_version, active_r2_key, body_indexed_hash, updated_at) VALUES (?, ?, 99, '旧章', 'v1', ?, NULL, 1) ON CONFLICT(item_id) DO UPDATE SET active_r2_key=excluded.active_r2_key, body_indexed_hash=NULL",
      )
      .bind(bid, itemId, legacyKey)
      .run();
    await tdb
      .prepare("UPDATE tomato_books SET fulltext_indexed = 0 WHERE book_id = ?")
      .bind(bid)
      .run();

    const { engine } = makeEngine(() => jsonRes({ code: 0 }));
    const origRead = engine.pub.readChapter.bind(engine.pub);
    engine.pub.readChapter = (async (b: string, i: string) => {
      if (b === bid && i === itemId)
        return {
          parsed: parseChapterHtml('<p idx="0">&#34;新解码正文词&#34;</p>'),
          title: "旧章",
          route: "155" as const,
          upstreamVersion: "v1",
          trace: [],
        };
      return origRead(b, i);
    }) as any;
    await handleManageLibrary(
      { action: "enable_fulltext_index", book_id: bid },
      makeCtx(engine),
    );
    const row = await tdb
      .prepare(
        "SELECT active_r2_key, body_indexed_hash FROM tomato_chapters WHERE item_id = ?",
      )
      .bind(itemId)
      .first<{ active_r2_key: string; body_indexed_hash: string | null }>();
    expect(row?.active_r2_key).toBeTruthy();
    expect(row?.active_r2_key).not.toBe(legacyKey);
    expect(row?.body_indexed_hash).toBeTruthy();
    const refreshed = await readStoredChapter(store, row!.active_r2_key);
    expect(refreshed?.v).toBe(2);
    expect(refreshed?.paragraphs[0]?.text).toBe('"新解码正文词"');
  });
});
