import { wasmCall, initWasm } from "../../servers/tomato-novel/wasm-core";

vi.mock("../../servers/tomato-novel/wasm-core", () => ({
  wasmCall: vi.fn(),
  initWasm: vi.fn(),
  setSignal: vi.fn(),
  setWasmStorage: vi.fn(),
}));
import { it, expect, vi } from "vitest";

import { serialize } from "../../servers/tomato-novel/guard";

import { backend, url, mock, reply, connect } from "./novel-fixture";
it("resolves only trusted book links without disclosing share data", async ({
  onTestFinished,
}) => {
  const { client, call } = await connect();
  const fetcher = vi.fn<typeof fetch>();
  vi.stubGlobal("fetch", fetcher);
  onTestFinished(async () => {
    vi.unstubAllGlobals();
    await client.close();
  });
  const book_id = "7663395604340411416";
  const book = { kind: "book", book_id };
  const short = "https://changdunovel.com/t/mKvYCXOehws/";
  const privateQuery = "user_id=alice&did=device42&encrypt_did=hidden42";
  const location =
    "https://changdunovel.com/ug/pages/book-share?book_id=" +
    book_id +
    "&" +
    privateQuery +
    "&zlink=https://example.org";
  const redirect = (url: string) =>
    new Response(null, { status: 302, headers: { Location: url } });
  const resolve = (url: string) =>
    client.callTool({ name: "resolve_link", arguments: { url } });
  const clean = (result: unknown) => {
    expect(JSON.stringify(result)).not.toMatch(
      /https?:|location|user_id|did|alice|device42|hidden42/i,
    );
  };
  for (const url of [
    "分享：https://fanqienovel.com/page/" + book_id + "。一起看！",
    "https://fanqienovel.com/page/" + book_id,
    "https://fanqienovel.com:443/?book_id=" + book_id,
  ])
    expect(await call("resolve_link", { url })).toMatchObject({
      ...book,
      freshness: { cached: false, age_sec: 0, ttl_sec: 21600 },
    });
  await call("resolve_link", { url: "   " }, true);
  const unsafe = [
    "https://changdunovel.com.evil.test",
    "http://changdunovel.com",
    "https://changdunovel.com:444",
    "https://127.0.0.1",
    "https://[::1]",
    "https://alice:password@changdunovel.com",
    "https://alice@fanqienovel.com",
  ];
  for (const base of unsafe)
    await call(
      "resolve_link",
      { url: base + "/t/test?book_id=" + book_id },
      true,
    );
  await call(
    "resolve_link",
    { url: "https://fanqienovel.com/?book_id=123x" },
    true,
  );
  expect(fetcher).not.toHaveBeenCalled();

  fetcher.mockResolvedValueOnce(redirect(location));
  const success = await resolve(short + "?" + privateQuery);
  expect(success.structuredContent).toMatchObject({
    ...book,
    freshness: { cached: false, age_sec: 0, ttl_sec: 21600 },
  });
  clean(success);
  expect(fetcher).toHaveBeenCalledExactlyOnceWith(short, {
    redirect: "manual",
    signal: expect.any(AbortSignal),
  });
  for (const target of [
    ...unsafe.map((base) => base + "/page/" + book_id),
    "/share?zlink=" + encodeURIComponent(location),
    "/share?book_id=12345&" + privateQuery,
  ]) {
    fetcher.mockClear().mockResolvedValueOnce(redirect(target));
    const failure = await resolve(short);
    expect(failure.isError).toBe(true);
    clean(failure);
    expect(fetcher).toHaveBeenCalledTimes(1);
  }
  for (const status of [400, 429, 502]) {
    fetcher.mockClear().mockResolvedValueOnce(new Response(null, { status }));
    const result = await resolve(short);
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain(
      status === 400 ? "invalid_link" : "upstream_error",
    );
    clean(result);
  }
  fetcher.mockClear().mockRejectedValueOnce(new Error(location));
  const failure = await resolve(short);
  expect(failure.isError).toBe(true);
  clean(failure);
  fetcher.mockClear().mockImplementation(async () => redirect("/t/next/"));
  await call("resolve_link", { url: short }, true);
  expect(fetcher).toHaveBeenCalledTimes(3);
});

it("filters and pages the static API directory without guest calls", async ({
  onTestFinished,
}) => {
  const { client, tools, call } = await connect();
  onTestFinished(() => client.close());
  mock.mockClear();
  expect(client.getInstructions()).toContain("list_read_apis");
  expect(tools.find((t) => t.name === "call_read_api")?.description).toContain(
    "list_read_apis",
  );
  const list = (args: Record<string, unknown> = {}) =>
    call("list_read_apis", args);
  const first = await list();
  expect(first).toMatchObject({
    total: 14,
    returned: 14,
    next_offset: null,
    has_more: false,
  });
  expect(first.categories).toContain("series");
  const tail = await list({ offset: 12, limit: 2 });
  expect(tail).toMatchObject({
    returned: 2,
    next_offset: null,
    has_more: false,
  });
  expect([...first.apis, ...tail.apis].some((api) => api.alias_of || api.promoted)).toBe(false);
  expect((await list({ offset: 50 })).apis).toEqual([]);
  const exact = "/api/v1/series/{id}/comments";
  const detail = await list({ path: exact, include_aliases: true });
  expect(detail.total).toBe(1);
  expect(detail.apis[0].preferred_tool).toBe("get_series_comments");
  expect(detail.apis[0].query_params).toContainEqual(
    expect.objectContaining({
      name: "count",
      type: "integer",
      required: false,
      default: 10,
    }),
  );
  expect((await list({ path: exact + "/", include_aliases: true })).apis[0].path).toBe(
    exact + "/{comment_id}/replies",
  );
  expect((await list({ keyword: "PLAYLET_ITEM_DURATION", include_aliases: true })).apis[0].path).toBe(
    "/api/v1/videos/{vid}/danmaku",
  );
  expect((await list({ keyword: "drama review", category: "comment", include_aliases: true })).total).toBe(3);
  expect((await list({ category: "audio", keyword: "/series/" })).total).toBe(
    0,
  );
  const alias = "/api/v1/books/{id}";
  expect(
    (await list({ path: alias, include_aliases: true })).apis[0],
  ).toMatchObject({
    alias_of: alias + "/detail",
    preferred_tool: "get_book_detail",
  });
  await call("list_read_apis", { limit: 51 }, true);
  expect(mock).not.toHaveBeenCalled();
});

it("dispatches every listed template through the real read-only path guard", async ({
  onTestFinished,
}) => {
  const { client, call, tools } = await connect();
  onTestFinished(() => client.close());
  const { apis, returned, total } = await call("list_read_apis", {
    include_aliases: true,
    limit: 50,
  });
  expect(total).toBe(27);
  expect(returned).toBe(total);
  expect(
    apis.filter((api: { alias_of?: string }) => api.alias_of),
  ).toHaveLength(5);
  const paths = new Set<string>();
  const primary = new Set([
    "search",
    "search/hot",
    "recommend/homepage",
    "recommend/series-feed",
    "category",
    "rank/123",
    "books/123/detail",
    "books/123/directory",
    "books/123/tones",
    "books/123/comments",
    "books/123/related",
    "books/123/chapters/summary",
    "items/123",
    "chapters/123",
    "chapters/123/novel",
    "chapters/123/reviews",
    "chapters/123/timeline",
    "audio/books/123/chapters/123",
    "series/123",
    "manga/123",
    "authors/123",
  ]);
  for (const api of apis) {
    const path = api.path.replace(/\{(\w+)\}/g, (_: string, name: string) => {
      expect(api.path_params).toContainEqual(
        expect.objectContaining({ name, type: "string" }),
      );
      return "123";
    });
    expect(path).toMatch(/^\/api\/v1\/[a-zA-Z0-9_./-]+$/);
    const route = path.slice(8);
    expect(primary.has(route)).toBe(false);
    expect(route).not.toMatch(
      /^(search\/suggest|account\/|auth\/|comments\/123\/replies|chapters\/(batch|full))|\/(add|digg|reply)$/,
    );
    if (api.preferred_tool)
      expect(tools.some((t) => t.name === api.preferred_tool)).toBe(true);
    paths.add(path);
    reply({ code: 0 });
    await call("call_read_api", { path });
    expect(mock).toHaveBeenLastCalledWith(path, undefined);
  }
  expect(paths.size).toBe(total);
});

it("uses real Streamable HTTP including GET downgrade and validates output schemas", async ({
  onTestFinished,
}) => {
  const { client, tools, trace, call } = await connect();
  onTestFinished(() => client.close());
  expect(trace).toEqual([
    "initialize:200",
    "notifications/initialized:202",
    "GET:405",
    "tools/list:200",
  ]);
  expect(tools).toHaveLength(35);
  expect(tools.every((t) => t.outputSchema?.type === "object")).toBe(true);
  for (const t of tools.filter((t) => t.name !== "submit_feedback")) {
    expect(t.title).toMatch(/^[ -~]+$/);
    expect(t.annotations).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: t.name !== "list_read_apis",
    });
  }
  const book = { book_id: 1 };
  for (const mode of ["normal", "empty", "big"]) {
    const empty = mode === "empty",
      big = mode === "big";
    const value = big ? "x".repeat(70000) : empty ? "" : "标题";
    reply({
      search_tabs: [
        { tab_type: 3, data: empty ? [] : [{ book_id: 1, book_name: value }] },
      ],
    });
    const search = await call("search_works", {
      query: "书",
      tab_type: big ? 3 : "book",
    });
    expect(search.items.length).toBe(empty || big ? 0 : 1);
    reply({ data: { book_id: 1, book_name: value } });
    const detail = await call("get_book_detail", book);
    expect(detail.id).toBe("1");
    reply({
      data: { item_data_list: empty ? [] : [{ item_id: 1, title: value }] },
    });
    const dir = await call("get_book_directory", book);
    reply({
      data: { content_decrypted: true, content: empty ? "<p></p>" : value },
    });
    const chapter = await call("get_chapter_content", { item_id: 1 });
    expect(chapter.returned_chars).toBe(big ? 6000 : empty ? 0 : 2);
    reply({ data: { tts_tones: empty ? [] : [{ id: 97, title: value }] } });
    const tones = await call("get_book_tones", book);
    if (mode === "normal") expect(tones.tts_tones[0].id).toBe("97");
    if (big)
      for (const data of [search, detail, dir, chapter, tones])
        expect(data.truncated).toBe(true);
  }
});

it("readiness and static API lookup bypass the saturated queue", async ({
  onTestFinished,
}) => {
  const { client, call } = await connect();
  onTestFinished(() => client.close());
  vi.mocked(wasmCall).mockClear();
  let release!: () => void;
  const hold = new Promise<void>((resolve) => (release = resolve));
  const queue = Array.from({ length: 9 }, () =>
    serialize(new AbortController().signal, () => hold),
  );
  try {
    const r = await backend(new Request("https://internal/health"));
    expect(r.status).toBe(200);
    expect(initWasm).toHaveBeenCalled();
    expect((await call("list_read_apis", {})).total).toBe(14);
    expect(
      await call("resolve_link", {
        url: "https://fanqienovel.com/page/7663395604340411416",
      }),
    ).toMatchObject({
      kind: "book",
      book_id: "7663395604340411416",
      freshness: { cached: false, age_sec: 0, ttl_sec: 21600 },
    });
    expect(wasmCall).not.toHaveBeenCalled();
    const busy = await backend(
      new Request("https://internal/mcp", {
        method: "POST",
        body: '{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"get_hot_search","arguments":{}}}',
      }),
    );
    expect(busy.status).toBe(429);
    expect(busy.headers.get("X-MCP-Queue-Ms")).toBe("0");
    expect(busy.headers.get("X-MCP-Exec-Ms")).toBe("0");
    expect(busy.headers.get("X-MCP-Kv-Err")).toBe("0,0");
    expect(busy.headers.get("X-MCP-Outcome")).toBe("busy");
  } finally {
    release();
    await Promise.all(queue);
  }
});
