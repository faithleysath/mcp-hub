import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  parseChapterHtml,
  decodeHtmlEntities,
} from "../../servers/tomato-novel/protocol/device";
import {
  parseComments,
  parseHighlights,
  parseHotTerms,
  parseMallChannels,
  parseSearchBooks,
  parseTopics,
} from "../../servers/tomato-novel/tools/parsers";
import { tools as tomatoTools } from "../../servers/tomato-novel/tools";
import { chapterKeyParts } from "../../servers/tomato-novel/ports";
import { assertLibraryKey } from "../../gateway/policy/library";
import { mapStatus } from "../../servers/tomato-novel/storage/library-store";

function fixture(name: string): any {
  return JSON.parse(readFileSync(`tests/fixtures/tomato/${name}.json`, "utf8"));
}

function toolByName(name: string) {
  const t = tomatoTools.find((x) => x.name === name) as any;
  if (!t) throw new Error(`missing tool ${name}`);
  return t;
}

describe("tomato golden fixtures from live upstream shapes", () => {
  it.each([
    [0, "completed"],
    ["0", "completed"],
    [" 1 ", "ongoing"],
    ["4", "hiatus"],
  ])("maps upstream creation status %s", (value, expected) => {
    expect(mapStatus(value)).toBe(expected);
  });
  it.each(["", "2", "unknown", null, undefined])(
    "leaves unsupported creation status %s unknown",
    (value) => expect(mapStatus(value)).toBeUndefined(),
  );
  it("parses main comment card nesting with numeric author_user_id", () => {
    const p = parseComments(fixture("book_reviews_105"));
    expect(p.comments).toHaveLength(2);
    expect(p.total).toBeGreaterThan(1000);
    expect(p.nextRawCursor).toBeTruthy();
    for (const c of p.comments) {
      expect(c.text.length).toBeGreaterThan(0);
      expect(c.author_name.length).toBeGreaterThan(0);
      expect(c.author_user_id).toMatch(/^\d+$/);
    }
    expect(p.score_summary?.score_count).toBeGreaterThan(0);
  });

  it("parses paragraph comments with position and nested user fields", () => {
    const p = parseComments(fixture("para_comments_111"));
    expect(p.comments).toHaveLength(2);
    for (const c of p.comments) {
      expect(c.text).not.toContain("skeleton");
      expect(c.author_name.length).toBeGreaterThan(0);
      expect(c.author_user_id).toMatch(/^\d+$/);
      expect(c.para_index).toBe(0);
    }
  });

  it("parses legacy and anonymous-UID containers without leaking encrypted IDs or creator_id", () => {
    for (const name of [
      "book_reviews_106_fallback",
      "para_comments_159_fallback",
      "chapter_comments_109",
      "bullet_comments_112",
    ]) {
      const p = parseComments(fixture(name));
      expect(p.comments.length, name).toBeGreaterThan(0);
      for (const c of p.comments) {
        expect(c.text.length, name).toBeGreaterThan(0);
        expect(c.author_name.length, `${name} author_name`).toBeGreaterThan(0);
        expect(c.author_user_id, `${name} author_user_id`).toBeUndefined();
      }
    }
    const cc = parseComments(fixture("chapter_comments_109"));
    expect(cc.total).toBeGreaterThan(100);
    expect(cc.hasMore).toBe(true);
  });

  it("parses reply cards with reply_id, capital Common and comment_list_info", () => {
    const p = parseComments(fixture("replies_113"));
    expect(p.comments).toHaveLength(2);
    expect(p.total).toBeGreaterThan(10);
    expect(p.nextRawCursor).toBeTruthy();
    for (const c of p.comments) {
      expect(c.comment_id.length).toBeGreaterThan(5);
      expect(c.author_user_id).toMatch(/^\d+$/);
    }
  });

  it("parses excerpts cell_abstract and startParaId, and does not short-circuit user topics", () => {
    const ex = parseHighlights(fixture("excerpts_115"), true);
    expect(ex).toHaveLength(2);
    expect(ex[0]!.text).toContain("大夏境内");
    expect(ex[0]!.para_index).toBe(60);
    expect(ex[1]!.para_index).toBe(85);

    const fb = parseHighlights(fixture("highlights_114"), true);
    expect(fb.length).toBeGreaterThanOrEqual(3);
    for (const h of fb) {
      expect(h.text.length).toBeGreaterThan(0);
      expect(Number.isInteger(h.para_index)).toBe(true);
    }

    const t = parseTopics(fixture("circle_topics_116_user_only"));
    expect(t).toHaveLength(2);
    expect(t[0]!.topic_id).toMatch(/^\d+$/);
    expect(t[0]!.title.length).toBeGreaterThan(0);
  });

  it("parses mall rank cards excluding recommendation cards and hot search_tag_data", () => {
    const mc = parseMallChannels({
      data: {
        tab_item: [
          {
            tab_type: 2,
            title: "小说",
            cell_data: [
              { cell_id_str: "1", title: "排行榜" },
              {
                cell_id_str: "2",
                title: "猜你喜欢",
                rank_with_category_data: {},
              },
            ],
          },
        ],
      },
    });
    expect(mc.rank_cards).toEqual([{ cell_id: "1", title: "排行榜" }]);

    const hot = parseHotTerms(fixture("search_072_hot"));
    expect(hot).toHaveLength(5);
    expect(hot[0]!.title).toContain("9.9");
    expect(hot[0]!.heat).toBeGreaterThan(1_000_000);
    expect(hot[0]!.rank).toBe(1);
  });

  it("parses book cards only from the requested search tab", () => {
    const f = fixture("search_070_tab5");
    const cards = parseSearchBooks(f, 5);
    expect(cards).toHaveLength(3);
    for (const c of cards) {
      expect(c.book_id).toMatch(/^\d+$/);
      expect(c.title.length).toBeGreaterThan(0);
    }
    const mixed = {
      search_tabs: [
        {
          tab_type: 1,
          data: [{ book_data: { book_id: "111111", book_name: "综合书" } }],
        },
        {
          tab_type: 5,
          data: [{ book_data: { book_id: "222222", book_name: "全文命中书" } }],
        },
      ],
    };
    expect(parseSearchBooks(mixed, 5).map((c) => c.book_id)).toEqual([
      "222222",
    ]);
  });

  it("extracts short story body from html_content rather than empty skeleton content", () => {
    const f = fixture("short_story_102");
    expect(f.content).toContain('"skeleton"');
    const parsed = parseChapterHtml(f.html_content);
    expect(parsed.valid).toBe(true);
    expect(parsed.paragraphs.length).toBeGreaterThan(50);
    expect(parsed.plainText).toContain("拖拉机");
  });

  it("decodes numeric and named entities once without double-decoding", () => {
    expect(
      decodeHtmlEntities("&#34;a&#34; &#x22;b&#x22; &quot;c&quot; &#39;d&#39;"),
    ).toBe('"a" "b" "c" \'d\'');
    expect(decodeHtmlEntities("&amp;#34; &#0; &#x110000;")).toBe(
      "&#34; &#0; &#x110000;",
    );
    const html =
      '<html><body><p idx="0">&#34;你好&#34; &#x4F60;好</p><p idx="1">第二段 &amp;</p></body></html>';
    const parsed = parseChapterHtml(html);
    expect(parsed.paragraphs.map((p) => p.text)).toEqual([
      '"你好" 你好',
      "第二段 &",
    ]);
    expect(parseChapterHtml("<p>&amp;amp;</p>").paragraphs[0]!.text).toBe(
      "&amp;",
    );
    expect(parsed.plainText).not.toMatch(/&#\d+;/);
    expect(parsed.puaCount).toBe(0);
    expect(parsed.valid).toBe(true);
  });

  it("keeps chapter body keys compatible with library policy whitelist", () => {
    const key = chapterKeyParts(
      "6982529841564224526",
      "6982825973376877086",
      "a".repeat(64),
    );
    expect(assertLibraryKey(key)).toBe(key);
  });
});

describe("tomato tool schemas after contract fixes", () => {
  it("accepts 83-char hyphenated item_version and chapter reply space", () => {
    const input = toolByName("list_community").inputSchemaObj;
    const ver83 =
      "c63f0e6195259adec926ae3209291854_1_1099f2b8324de5f-3fbc6c682cbeca071b7db0138448befa";
    expect(ver83.length).toBe(83);
    const parsed = input.parse({
      kind: "replies",
      book_id: "6982529841564224526",
      comment_id: "6982750135201760035",
      item_version: ver83,
      reply_space: "chapter",
    });
    expect(parsed.item_version).toBe(ver83);
    expect(parsed.reply_space).toBe("chapter");
    expect(
      input.safeParse({ kind: "para_counts", item_version: "x".repeat(257) })
        .success,
    ).toBe(false);
  });

  it("aligns paragraph_id integer/nullable on progress inputs and outputs", () => {
    const itemSchema = (
      toolByName("get_progress").output as any
    ).shape.items.unwrap().element;
    const base = {
      book_id: "6982529841564224526",
      item_id: "6982735801973113351",
      paragraph_offset: 0,
      progress_rate: 0.5,
      read_timestamp_ms: 1_700_000_000_000,
    };
    expect(itemSchema.safeParse({ ...base, paragraph_id: 17 }).success).toBe(
      true,
    );
    expect(itemSchema.safeParse({ ...base, paragraph_id: null }).success).toBe(
      true,
    );
    expect(itemSchema.safeParse({ ...base, paragraph_id: "17" }).success).toBe(
      false,
    );
    const putOut = toolByName("put_progress").output;
    expect(
      putOut.safeParse({
        book_id: base.book_id,
        item_id: base.item_id,
        paragraph_id: 5,
        paragraph_offset: 2,
        progress_rate: 0.1,
        read_timestamp_ms: base.read_timestamp_ms,
        synced_to_app: true,
        freshness: {
          fetched_at: new Date().toISOString(),
          age_sec: 0,
          cached: false,
          ttl_sec: 0,
        },
        source: "upstream",
        lane: "user",
        stale: false,
        degraded: false,
        message: null,
      }).success,
    ).toBe(true);
  });

  it("requires remote_bookmarks on marked-book summary output", () => {
    const itemSchema = (
      toolByName("list_marks").output as any
    ).shape.books.unwrap().element;
    expect(
      itemSchema.safeParse({
        book_id: "1",
        title: "t",
        remote_highlights: 0,
        remote_bookmarks: 1,
        local_notes: 0,
        local_bookmarks: 0,
      }).success,
    ).toBe(true);
    expect(
      itemSchema.safeParse({
        book_id: "1",
        title: "t",
        remote_highlights: 0,
        local_notes: 0,
        local_bookmarks: 0,
      }).success,
    ).toBe(false);
  });
});
