import { UpstreamError } from "../../servers/tomato-novel/client";

vi.mock("../../servers/tomato-novel/wasm/fqapi_core.wasm", () => ({
  default: {},
}));
vi.mock("../../servers/tomato-novel/wasm-core", () => ({
  wasmCall: vi.fn(),
  initWasm: vi.fn(),
  setSignal: vi.fn(),
  setWasmStorage: vi.fn(),
}));
import { it, expect, vi } from "vitest";

import { catalog } from "../../catalog";

import { mock, reply, connect } from "./novel-fixture";
it("stops on empty search tabs and filters just one upstream page", async ({
  onTestFinished,
}) => {
  const { client, call } = await connect();
  onTestFinished(() => client.close());
  const args = { query: "死亡搁浅", tab_type: "book" };
  for (const tab_type of [1, 2, 3, 4, 5, 6, 8, 11, 13]) {
    reply({
      search_tabs: [{ tab_type, data: [], has_more: true, next_offset: 10 }],
    });
    const page = await call("search_works", {
      ...args,
      tab_type: (
        {
          1: "all",
          2: "audio",
          3: "book",
          4: "community",
          5: "fulltext",
          6: "user",
          8: "manga",
          11: "video",
          13: "shop",
        } as Record<number, string>
      )[tab_type],
    });
    expect(page).toMatchObject({
      items: [],
      has_more: false,
      next_offset: null,
    });
    expect(page).not.toHaveProperty("unfiltered_next_offset");
  }

  const book = {
    book_id: 1,
    book_name: "长篇",
    word_number: 100000,
    score: 8,
    cover: "url",
  };
  const page = {
    tab_type: 3,
    title: "书籍",
    has_more: true,
    next_offset: 30,
    data: [
      book,
      { ...book, book_id: 2, word_number: 500 },
      { ...book, book_id: 3, score: 7 },
      { book_id: 4, book_name: "未知" },
    ],
  };
  const search = (options = {}) => {
    reply({ search_tabs: [page] });
    return call("search_works", { ...args, ...options });
  };
  const lean = await search();
  expect(lean.items).toHaveLength(4);
  expect(lean.items[0]).not.toHaveProperty("cover");
  expect(lean).not.toHaveProperty("tabs");
  expect(
    await search({
      include_cover: true,
      include_tabs: true,
      min_word_count: 100000,
      min_score: 8,
    }),
  ).toMatchObject({
    items: [{ id: "1", cover: "url" }],
    tabs: [{ tab_type: "book", title: "书籍" }],
    has_more: true,
    next_offset: 30,
  });
  expect(await search({ min_score: 9 })).toMatchObject({
    items: [],
    has_more: false,
    next_offset: null,
    unfiltered_next_offset: 30,
  });
  expect(await search({ offset: 30 })).toMatchObject({
    has_more: false,
    next_offset: null,
  });
  page.data[1].book_name = "x".repeat(60000);
  expect(await search({ min_score: 8 })).toMatchObject({
    truncated: true,
    items: [{ id: "1" }],
    has_more: false,
    next_offset: null,
  });
});

it("checks business codes, continuation failures, semantic tabs and bounded raw output", async ({
  onTestFinished,
}) => {
  const { client, call } = await connect();
  onTestFinished(() => client.close());
  for (const [name, args] of [
    ["get_book_detail", { book_id: 1 }],
    ["get_author_profile", { author_id: 2 }],
    ["call_read_api", { api_id: "recommend_channels" }],
  ] as const) {
    reply({ code: "42", message: "private detail" });
    expect((await call(name, args, true)).code).toBe("REQUEST_FAILED");
  }
  reply([{ title: "sample", secret: "no" }]);
  expect(
    await call("call_read_api", { api_id: "recommend_channels" }),
  ).toMatchObject({
    items: [{ title: "sample" }],
    freshness: { cached: false, age_sec: 0, ttl_sec: 0 },
  });
  reply({ data: { tab_item: [{ tab_type: 2 }] } });
  expect((await call("get_homepage", {})).items).toEqual([]);
  reply({ data: [{ search_tag_data: [{ title: "推荐" }] }] });
  expect((await call("get_hot_search", {})).items).toEqual([{ title: "推荐" }]);
  reply({});
  expect((await call("get_rank_catalog", {})).available).toBe(false);
  reply({});
  expect((await call("get_related_works", { book_id: 1 })).items).toEqual([]);
  const prevFetch = globalThis.fetch;
  try {
    for (const comment of [[], [{ comment_id: "1", text: "好" }]]) {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => Response.json({ code: 0, data: { comment } })),
      );
      expect(
        (await call("get_book_comments", { book_id: 1 })).items?.length ?? 0,
      ).toBe(comment.length);
    }
  } finally {
    vi.stubGlobal("fetch", prevFetch);
  }
  await call(
    "call_read_api",
    { api_id: "recommend_channels", allow_codes: [42] },
    true,
  );
  reply({ code: 1301008 });
  expect(
    await call("get_chapter_timeline", { item_id: 3, tone_id: 97 }),
  ).toMatchObject({ available: false, tone_id: "97" });
  reply({ data: {} });
  await call("get_audio_source", { book_id: 1, item_id: 2, tone_id: 97 });
  expect(mock).toHaveBeenLastCalledWith("/api/v1/audio/books/1/chapters/2", {
    tone_id: "97",
  });
  reply({});
  expect(
    (await call("get_rank_board", { rank_id: 1, algo_type: 2 })).rank_name,
  ).toBeNull();
  reply({ search_tabs: [{ tab_type: 2 }] });
  expect(
    (await call("search_works", { query: "a", tab_type: "book" }, true)).code,
  ).toBe("INVALID_ARGUMENTS");
  for (const tab_type of ["drama", "video"]) {
    reply({ code: 99 });
    expect(
      (
        await call(
          "get_homepage",
          {
            tab_type,
            cursor: btoa(
              encodeURIComponent(
                JSON.stringify({ cell: "123", session: "", offset: 1 }),
              ),
            ),
          },
          true,
        )
      ).code,
    ).toBe("REQUEST_FAILED");
  }
  mock.mockRejectedValueOnce(
    new UpstreamError("opaque", {
      code: "directory_too_large",
      status: 413,
    }),
  );
  expect(await call("get_book_directory", { book_id: 1 }, true)).toMatchObject({
    code: "LIMIT_EXCEEDED",
    message: expect.stringContaining("4 MiB"),
  });
  mock.mockRejectedValueOnce(
    new UpstreamError("上游完整目录", { status: 413 }),
  );
  expect((await call("get_book_directory", { book_id: 1 }, true)).message).toBe(
    "Upstream response too large. Try a smaller resource",
  );
  for (const args of [
    { book_id: "abc" },
    { book_id: 1, limit: 201 },
    { book_id: 1e18 },
  ])
    await call("get_book_directory", args, true);
});
it("pages local collections and both chapter sources", async ({
  onTestFinished,
}) => {
  const { client, call } = await connect();
  onTestFinished(() => client.close());
  const rows = Array.from({ length: 120 }, (_, i) => ({
    item_id: i + 1,
    id: i + 1,
    book_id: i + 1,
    vid: i + 1,
  }));
  for (const [name, args, data, count] of [
    ["get_book_directory", { book_id: 1 }, { item_data_list: rows }, 25],
    ["list_categories", {}, { down_category: rows }, 30],
    [
      "get_series_detail",
      { series_id: 1 },
      { video_data: { series_id: 1, video_list: rows } },
      20,
    ],
    [
      "get_manga_images",
      { item_id: 1, book_id: 2 },
      { images: rows.map((x) => String(x.id)) },
      20,
    ],
    [
      "get_author_profile",
      { author_id: 1 },
      { user_id: 1, author_book_info: rows },
      10,
    ],
    [
      "get_chapter_timeline",
      { item_id: 1 },
      { speech_text: rows.map(() => "[1,1]<1,1,1>词").join("\n") },
      100,
    ],
  ] as const) {
    reply({ data });
    expect(await call(name, { ...args, offset: 1 })).toMatchObject({
      offset: 1,
      returned: count,
      has_more: true,
      next_offset: count + 1,
    });
  }
  reply({
    data: {
      item_data_list: rows.map((r) => ({ ...r, title: "章".repeat(4000) })),
    },
  });
  const clipped = await call("get_book_directory", { book_id: 1, offset: 2 });
  expect(clipped.truncated).toBe(true);
  expect(clipped.next_offset).toBe(2 + clipped.items.length);
  reply({ data: { content_decrypted: true, content: '"'.repeat(50000) } });
  const escaped = await call("get_chapter_content", {
    item_id: 1,
    max_chars: 50000,
  });
  expect(escaped.next_offset).toBe(escaped.content.length);
  expect(escaped.has_more).toBe(true);
  for (const legacy of [false, true]) {
    if (legacy) reply({}, 500);
    reply({ data: { content_decrypted: true, content: "abcdef" } });
    expect(
      await call("get_chapter_content", {
        item_id: 1,
        offset: 2,
        max_chars: 2,
      }),
    ).toMatchObject({ content: "cd", total_chars: 6, next_offset: 4 });
  }
});

it("links chapter previews, item lookup and paged adaptations to existing tools", async ({
  onTestFinished,
}) => {
  const { client, call, tools } = await connect();
  onTestFinished(() => client.close());
  expect(
    tools
      .filter((t) => t.name !== "submit_feedback")
      .map((t) => [t.name, t.title])
      .sort(),
  ).toEqual(catalog[0].tools.map((t) => [t.name, t.title]).sort());
  const book_id = "6982529841564224526";
  reply({
    code: "200",
    data: { summary_item_data: [{ item_id: 3, summary: "上游预览" }] },
  });
  const previews = await call("get_chapter_summaries", {
    book_id,
    item_ids: [3, "4"],
  });
  expect(previews).toMatchObject({
    book_id,
    returned: 1,
    items: [{ item_id: "3", summary: "上游预览" }],
    missing_item_ids: ["4"],
  });
  expect(mock).toHaveBeenLastCalledWith(
    "/api/v1/books/" + book_id + "/chapters/summary",
    { item_ids: ["3", "4"] },
  );
  reply({
    code: 0,
    data: [
      {
        book_id,
        item_id: "3",
        title: "第一章",
        book_name: "作品",
        chapter_number: "1",
      },
    ],
  });
  const item = await call("get_item_info", { item_id: 3 });
  expect(item).toMatchObject({
    book_id,
    item_id: "3",
    title: "第一章",
    chapter_number: 1,
  });
  reply({ data: { book_id } });
  expect((await call("get_book_detail", { book_id: item.book_id })).id).toBe(
    book_id,
  );
  reply({
    seriesId: "99",
    lastMatchedChapterId: "4",
    chapters: [3, 4].map((chapterId) => ({
      chapterId,
      seriesId: 99,
      videoId: chapterId + 10,
    })),
  });
  const adaptation = await call("get_book_adaptation", {
    book_id: 1,
    limit: 1,
  });
  expect(mock).toHaveBeenLastCalledWith("/v1/books/1/adaptation", undefined);
  expect(adaptation).toMatchObject({
    matched: true,
    series_id: "99",
    next_offset: 1,
    items: [{ item_id: "3", series_id: "99", video_id: "13" }],
  });
  reply({ data: { video_data: { series_id: 99 } } });
  expect(
    (await call("get_series_detail", { series_id: adaptation.series_id }))
      .series_id,
  ).toBe("99");
});
it("keeps chapter review indexes and rejects uppercase business errors", async ({
  onTestFinished,
}) => {
  const { client, call } = await connect();
  onTestFinished(() => client.close());
  reply({ data: { data: { "0": { count: 2 } } } });
  const index = await call("get_chapter_reviews", { item_id: 2 });
  expect(index.items).toMatchObject([{ paragraph_index: 0, count: 2 }]);
  for (const payload of [
    { Code: 110001 },
    { BaseResp: { StatusCode: "110001" } },
  ]) {
    reply(payload);
    const err = await call(
      "call_read_api",
      { api_id: "book_share", book_id: "1" },
      true,
    );
    expect(err.code).toBe("REQUEST_FAILED");
  }
});
it("carries selection and filter tokens from category tiles to cursor pages", async ({
  onTestFinished,
}) => {
  const { client, call } = await connect();
  onTestFinished(() => client.close());
  const selection =
    "category_id=2&category_type=7&genre_type=0&query_gender=2&selected_items=3%2C4&selected_item_from_front_page=3";
  const link =
    "dragon1967://categorySearch?categoryId=2&categoryName=分类&category_type=7&genreType=0&gender=2&selected_items=3%2C4&selected_item_from_front_page=3&source=front_category";
  const data = {
    category_tab_config: { tab_list: [{ category_tab: 1, tab_name: "男生" }] },
    category_tab_data: {
      category_tab: 1,
      cell_data: [
        {
          cell_name: "主题",
          atom_data: [
            {
              category_data: {
                category_id: 1,
                name: "无令牌",
                category_landpage_url:
                  "dragon1967://categorySearch?categoryId=1",
              },
            },
            {
              category_data: {
                category_id: 2,
                name: "分类",
                tag: 1,
                category_landpage_url: link,
              },
            },
          ],
        },
      ],
    },
  };
  reply({ data });
  const original = await call("list_categories", {});
  expect(original.items).toEqual([
    { id: "1", name: "无令牌", group: "主题" },
    { id: "2", name: "分类", group: "主题" },
  ]);
  reply({ data });
  const page = await call("list_categories", {
    category_tab: 1,
    mode: "selection",
  });
  expect(mock).toHaveBeenLastCalledWith("/api/v1/category", {
    category_tab: 1,
  });
  expect(page.available).toBe(true);
  expect(page.items).toEqual([
    { id: "2", name: "分类", dim: "1", hot: true, selection },
  ]);
  reply({
    items: [{ bookId: 7, title: "书籍", authorId: 8 }],
    filters: [{ id: "order", options: [{ id: "o_2" }] }],
    nextCursor: 40,
  });
  const result = await call("get_category_results", {
    selection: page.items[0].selection,
  });
  expect(result.next_cursor).toBe("40");
  expect(result.items[0]).toMatchObject({ book_id: "7", author_id: "8" });
  const group = result.filters[0];
  reply({
    items: [{ bookId: "9", title: "标题".repeat(40000) }],
    nextCursor: "80",
  });
  const clipped = await call("get_category_results", {
    selection,
    cursor: result.next_cursor,
    filters: { [group.id]: group.options[0].id },
  });
  expect(mock).toHaveBeenLastCalledWith("/v1/category-results", {
    selection,
    cursor: "40",
    filters: '{"order":"o_2"}',
  });
  expect(clipped).toMatchObject({
    returned: 0,
    next_cursor: null,
    truncated: true,
    has_more: true,
    message: expect.any(String),
  });
  expect(clipped).not.toHaveProperty("next_offset");
  reply({ items: [], nextCursor: null });
  expect(await call("get_category_results", { selection })).toMatchObject({
    next_cursor: null,
    items: [],
    has_more: false,
  });
});
it("distinguishes legitimate empty lists, missing items, and guest failures", async ({
  onTestFinished,
}) => {
  const { client, call } = await connect();
  onTestFinished(() => client.close());
  reply({ code: 0, data: { summary_item_data: [] } });
  expect(
    await call("get_chapter_summaries", { book_id: 1, item_ids: [2] }),
  ).toMatchObject({ items: [], missing_item_ids: ["2"] });
  reply({ data: [] });
  expect((await call("get_item_info", { item_id: 2 }, true)).code).toBe(
    "NOT_FOUND",
  );
  reply({ seriesId: "", chapters: [] });
  expect(await call("get_book_adaptation", { book_id: 1 })).toMatchObject({
    matched: false,
    series_id: null,
    items: [],
  });
  reply({ data: { down_category: [{ id: 1, name: "旧版分类" }] } });
  expect(await call("list_categories", { mode: "selection" })).toMatchObject({
    available: false,
    items: [],
    message: expect.any(String),
  });
  for (const [name, args] of [
    ["get_chapter_summaries", { book_id: 1, item_ids: [2] }],
    ["get_book_adaptation", { book_id: 1 }],
    ["get_item_info", { item_id: 2 }],
    ["get_category_results", { selection: "abc" }],
    ["list_categories", { mode: "selection" }],
  ] as const) {
    for (const [status, data] of [
      [400, { success: false, error: "private" }],
      [200, { success: false, error: "private" }],
      [200, { code: 17 }],
      [200, {}],
    ] as const) {
      reply(data, status);
      expect(JSON.stringify(await call(name, args, true))).not.toContain(
        "private",
      );
    }
  }
});
it("rejects invalid inputs and restricted generic paths before the guest", async ({
  onTestFinished,
}) => {
  const { client, call } = await connect();
  onTestFinished(() => client.close());
  mock.mockClear();
  for (const path of [
    "/v1/categories",
    "/v1/auth/clear",
    "/api/v1/chapters/batch",
    "/api/v1/chapters/full",
    "/api/v1/account/history",
    "/api/v1/videos/1/danmaku/add",
    "/api/v1/comments/1/digg",
    "/api/v1/comments/1/reply",
    "/api/v1/series/1/comments/add",
  ])
    await call("call_read_api", { path }, true);
  for (const item_ids of [[], Array(21).fill(1), ["-1"]])
    await call("get_chapter_summaries", { book_id: 1, item_ids }, true);

  await call("get_category_results", { selection: "x", cursor: "bad" }, true);
  expect(mock).not.toHaveBeenCalled();
});

it("filters search section/community containers without dropping books titled 社区", async ({
  onTestFinished,
}) => {
  const { client, call } = await connect();
  onTestFinished(() => client.close());
  reply({
    search_tabs: [
      {
        tab_type: 1,
        title: "综合",
        has_more: true,
        next_offset: 10,
        data: [
          {
            book_id: "104",
            cell_id: 1000,
            cell_name: "社区",
            search_result_id: "104",
            show_type: 152,
            cell_data: [{ show_type: 171, topic_data: [{ title: "话题" }] }],
          },
          {
            book_id: "205",
            cell_name: "话题入口",
            show_type: 152,
          },
          {
            book_id: "306",
            topic_data: [{ title: "帖子" }],
          },
          {
            book_id: "7000000000000000001",
            book_name: "社区",
          },
          {
            book_id: "7284923664615607337",
            show_type: 110,
            book_data: [
              {
                book_id: "7284923664615607337",
                book_name: "这个国运有点诡",
                author: "白衣铁匠",
              },
            ],
          },
        ],
      },
    ],
  });
  const res = await call("search_works", {
    query: "同行白月魁",
    tab_type: "all",
  });
  expect(res.items.map((x: any) => ({ id: x.id, title: x.title, kind: x.kind }))).toEqual([
    { id: "7000000000000000001", title: "社区", kind: "book" },
    { id: "7284923664615607337", title: "这个国运有点诡", kind: "book" },
  ]);
  expect(res.has_more).toBe(true);
  expect(res.next_offset).toBe(10);

  reply({
    search_tabs: [
      {
        tab_type: 1,
        title: "综合",
        has_more: true,
        next_offset: 10,
        data: [
          {
            book_id: "104",
            cell_name: "社区",
            show_type: 152,
            cell_data: [{ show_type: 171, topic_data: [{ title: "话题" }] }],
          },
        ],
      },
    ],
  });
  const onlyCommunity = await call("search_works", {
    query: "同行白月魁",
    tab_type: "all",
  });
  expect(onlyCommunity).toMatchObject({
    items: [],
    has_more: false,
    next_offset: null,
  });
});

it("adds rank_sub_info_type=1 and category_id for non-zero rank categories only", async () => {
  const { normalizeRankRequestUrl } = await vi.importActual<
    typeof import("../../servers/tomato-novel/wasm-core")
  >("../../servers/tomato-novel/wasm-core");
  const base =
    "https://api5-normal-sinfonlineb.fqnovel.com/reading/bookapi/bookmall/cell/change/v1/?algo_type=104&rank_sub_info_id=8&rank_sub_info_type=0&offset=0";
  const filtered = new URL(normalizeRankRequestUrl(base));
  expect(filtered.searchParams.get("rank_sub_info_id")).toBe("8");
  expect(filtered.searchParams.get("rank_sub_info_type")).toBe("1");
  expect(filtered.searchParams.get("category_id")).toBe("8");
  expect(filtered.searchParams.get("algo_type")).toBe("104");

  const allUrl =
    "https://api5-normal-sinfonlineb.fqnovel.com/reading/bookapi/bookmall/cell/change/v1/?algo_type=104&rank_sub_info_id=0&rank_sub_info_type=0";
  expect(normalizeRankRequestUrl(allUrl)).toBe(allUrl);

  const otherUrl =
    "https://api5-normal-sinfonlineb.fqnovel.com/reading/bookapi/search/tab/v?rank_sub_info_id=8&rank_sub_info_type=0";
  expect(normalizeRankRequestUrl(otherUrl)).toBe(otherUrl);

  const invalidIdUrl =
    "https://api5-normal-sinfonlineb.fqnovel.com/reading/bookapi/bookmall/cell/change/v1/?algo_type=104&rank_sub_info_id=abc&rank_sub_info_type=0";
  expect(normalizeRankRequestUrl(invalidIdUrl)).toBe(invalidIdUrl);
});
