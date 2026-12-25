import { policy } from "../../shared/policy";
import { summarize } from "../../gateway/features/digest";
import { fixture, oauth } from "./db";
const auth = oauth("/mcp/tomato-novel");
import { it, expect, vi, afterEach } from "vitest";
import gateway, { type Env } from "../../gateway/router";
import { makeFreshness, TOMATO_TTL } from "../../shared/tomato";
import { canonical } from "../../gateway/adapters/tomato";

import { readFileSync } from "node:fs";
vi.mock("../../gateway/codemode/wasm", () => ({
  default: Reflect.construct(WebAssembly.Module, [
    readFileSync(
      "node_modules/@jitl/quickjs-wasmfile-release-sync/dist/emscripten-module.wasm",
    ),
  ]),
}));

afterEach(() => vi.unstubAllGlobals());
const plot = {
  summary: "小王出门散步遇雨归家。".repeat(9),
  key_events: ["出门", "归家"],
  characters: ["小王"],
  terms: [],
  cliffhanger: null,
};
function setup() {
  const { db, DB } = fixture();
  const cache = new Map<string, Response>();
  vi.stubGlobal("caches", {
    default: {
      match: async (k: string) => cache.get(k)?.clone(),
      put: async (k: string, v: Response) => cache.set(k, v),
    },
  });
  const run = vi.fn().mockResolvedValue({
    choices: [{ message: { content: JSON.stringify(plot) } }],
  });
  const fetch = vi.fn(async (r: Request) => {
    const { id, params } = await r.json<any>();
    const item_id = params.arguments.item_id;
    const data = item_id
      ? {
          item_id,
          title: "雨",
          content_decrypted: true,
          content: "小王出门。下雨了。小王归家。",
        }
      : params.name === "resolve_link"
        ? { book_id: "123" }
        : params.name === "get_book_detail"
          ? { id: "1", title: "雨" }
          : { items: [{ id: "1" }] };
    Object.assign(data, {
      freshness: makeFreshness(
        TOMATO_TTL[params.name],
        false,
        new Date(Date.now()).toISOString(),
      ),
    });
    return Response.json(
      {
        id,
        jsonrpc: "2.0",
        result: {
          content: [{ type: "text", text: JSON.stringify(data) }],
          structuredContent: data,
        },
      },
      { headers: { "X-MCP-Outcome": "ok" } },
    );
  });
  const env = {
    TOMATO_NOVEL: { fetch },
    AI: { run },
    DB,
  } as unknown as Env;
  async function call(name: string, args: object, id: number | string = 1) {
    const req = new Request(
      "https://mcp.isok.dev/mcp" + (name === "run_code" ? "" : "/tomato-novel"),
      {
        headers: {
          ...(name === "run_code" ? oauth("/mcp") : auth),
          "MCP-Protocol-Version": "2025-11-25",
        },
        method: "POST",
        body: JSON.stringify({
          id,
          jsonrpc: "2.0",
          method: "tools/call",
          params: { name, arguments: args },
        }),
      },
    );
    const msg = await (
      await gateway.fetch(req, env, {
        waitUntil: () => {},
      } as unknown as ExecutionContext)
    ).json<any>();
    return msg;
  }
  return {
    call,
    run,
    cache,
    fetch,
    db,
    DB,
  };
}
it("shares only business results across ids and canonicalizes nested arguments", async () => {
  using clock = vi.spyOn(Date, "now").mockReturnValue(Date.now());
  const { cache, call, fetch } = setup();
  expect(canonical({ b: 1, a: { d: undefined, c: 2 } })).toBe(
    '{"a":{"c":2},"b":1}',
  );
  for (const name of ["search_works", "get_book_detail", "resolve_link"]) {
    await call(name, { b: 1, a: 2 });
    expect((await call(name, { a: 2, b: 1 }, "new")).id).toBe("new");
  }
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(
    [...cache.values()].map((v) => v.headers.get("Cache-Control")),
  ).toEqual([150, 900, 21600].map((n) => "public, max-age=" + n));
  for (const v of cache.values())
    expect(await v.json()).not.toHaveProperty("id");
});
it("fills edge only for remaining whole seconds and refuses stale hits", async () => {
  const { call, fetch, cache } = setup();
  const now = Date.now();
  using clock = vi.spyOn(Date, "now").mockReturnValue(now);
  const fetched = new Date(now - 147500).toISOString();
  const data = { items: [1], freshness: makeFreshness(150, true, fetched) };
  fetch.mockImplementation(async () =>
    Response.json(
      {
        jsonrpc: "2.0",
        id: 1,
        result: {
          structuredContent: data,
          content: [{ type: "text", text: JSON.stringify(data) }],
        },
      },
      { headers: { "X-MCP-Outcome": "ok" } },
    ),
  );
  await call("search_works", {});
  expect([...cache.values()][0].headers.get("Cache-Control")).toBe(
    "public, max-age=2",
  );
  clock.mockReturnValue(now + 1000);
  const hit = (await call("search_works", {})).result;
  expect(hit.structuredContent.freshness).toMatchObject({
    fetched_at: fetched,
    age_sec: 148,
    cached: true,
  });
  expect(JSON.parse(hit.content[0].text)).toEqual(hit.structuredContent);
  expect(fetch).toHaveBeenCalledOnce();
  clock.mockReturnValue(now + 3000);
  await call("search_works", {});
  expect(fetch).toHaveBeenCalledTimes(2);
  cache.clear();
  await call("search_works", {});
  expect(cache.size).toBe(0);
});
it("skips upstream errors, risk controls and empty pages", async () => {
  const { fetch, call, cache } = setup();
  for (const [value, isError, status] of [
    [{ items: [] }, false, "ok"],
    [{ topics: [1], chapters: [1], volumes: [1], matches: [1] }, false, "ok"],
    [{ items: [1] }, true, "ok"],
    [{ items: [1] }, false, "busy"],
    [{ code: 429, items: [1] }, false, "ok"],
    [{}, false, "ok"],
  ] as const) {
    fetch.mockResolvedValueOnce(
      Response.json(
        {
          id: 1,
          jsonrpc: "2.0",
          result: {
            isError,
            content: [{ type: "text", text: JSON.stringify(value) }],
          },
        },
        { headers: { "X-MCP-Outcome": status } },
      ),
    );
    await call("search_works", { query: "x" });
  }
  expect(cache.size).toBe(0);
});
it("merges narrative sections, filters invented terms and rejects fictional characters", async () => {
  const run = vi.fn(async () => ({
    response: { ...plot, terms: [{ name: "虚构", note: "未出现" }] },
  }));
  const env = { AI: { run } } as unknown as Env;
  const text = "小王归家。".repeat(5000);
  expect(
    await summarize(
      env,
      policy.models.summary,
      text,
      "narrative",
      AbortSignal.timeout(5000),
    ),
  ).toMatchObject({ terms: [], characters: ["小王"] });
  expect(run).toHaveBeenCalledTimes(3);
  await expect(
    summarize(
      env,
      policy.models.summary,
      "不存在的角色",
      "narrative",
      AbortSignal.timeout(5000),
    ),
  ).rejects.toThrow();
});
