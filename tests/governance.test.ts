import { it, expect, vi } from "vitest";
import { Windows, limiter } from "../apps/gateway/platform/limits";
import { query, scope } from "../apps/gateway/platform/scope";
import { runtime, settings } from "../apps/gateway/platform/runtime";
import { handshake, search, run } from "../apps/gateway/codemode";
import type { Env } from "../apps/gateway";
import { readFileSync } from "node:fs";
vi.mock("../apps/gateway/codemode/wasm", () => ({
  default: Reflect.construct(WebAssembly.Module, [
    readFileSync(
      "node_modules/@jitl/quickjs-wasmfile-release-sync/dist/emscripten-module.wasm",
    ),
  ]),
}));
const parse = (s: string) => query(new URL("https://mcp.isok.dev/mcp?" + s));
it.each([
  "other=1",
  "services=bilibili&services=bilibili",
  "tools=missing",
  "services=",
  "services=missing",
  "exclude=missing",
  "tools=bilibili.bili_frames,",
  "__proto__=x",
  "tools=" + "a".repeat(2048),
])("rejects invalid selection %.32s", (s) => expect(parse(s)).toBeNull());
it("unions services and qualified names, subtracts exclusions before maintenance", () => {
  const f = parse(
    "services=bilibili&tools=tomato-novel.get_hot_search&exclude=bilibili.bili_frames",
  )!;
  expect(scope(f).allowed.size).toBe(15);
  expect(scope({ exclude: ["bilibili.bili_frames"] }).allowed.size).toBe(50);
  const a = scope(f, {
    bilibili: { enabled: false, maintenanceMessage: "offline" },
  });
  expect(a.notice).toContain("offline");
  expect(JSON.parse(search({}, a)).tools).toHaveLength(1);
  expect(handshake("tools/list", "", a)).toMatchObject({
    tools: [
      {},
      {},
      { inputSchema: { properties: { service: { enum: ["tomato-novel"] } } } },
    ],
  });
});
it("freezes only selected bindings, checks the host after normalization", async () => {
  const invoke = vi.fn();
  const env = {
    LEDGER: {
      idFromName: vi.fn(),
      get: () => ({ fetch: async () => Response.json(true) }),
    },
  } as unknown as Env;
  const call = (code: string) =>
    run(
      env,
      "hash",
      code,
      invoke,
      scope({ tools: ["tomato-novel.get_hot_search"] }),
    );
  const result = await call(
    "return [Object.isFrozen(hub),Object.isFrozen(hub.tomato_novel),typeof hub.bilibili,Object.keys(hub.tomato_novel)]",
  );
  expect(JSON.parse((result.content[0] as { text: string }).text)).toEqual([
    true,
    true,
    "undefined",
    ["get_hot_search"],
  ]);
  await expect(
    call("return hub.call('tomato_novel','get_categories')"),
  ).rejects.toThrow("Tool not allowed in this endpoint");
  await expect(
    call("return hub.call('bilibili','bili_frames')"),
  ).rejects.toThrow("Tool not allowed");
  expect(invoke).not.toHaveBeenCalled();
});
it("charges windows atomically, rotates on demand, and isolates shards", async () => {
  const cap = { minute: 2, burst: 1 },
    w = new Windows();
  expect(w.take([["a", cap]], 0)).toBe(0);
  expect(
    w.take(
      [
        ["b", cap],
        ["a", cap],
      ],
      1,
    ),
  ).toBe(10);
  expect(w.take([["b", cap]], 1)).toBe(0);
  expect(w.take([["a", cap]], 10000)).toBe(0);
  expect(w.take([["a", cap]], 20000)).toBe(60);
  expect(w.take([["a", cap]], 60000)).toBe(0);
  const calls: [string, unknown[]][] = [];
  const env = {
    LIMITER: {
      idFromName: (s: string) => s,
      get: (s: string) => ({
        fetch: async (_: string, o: { body: string }) => {
          calls.push([s, JSON.parse(o.body)]);
          return Response.json(0);
        },
      }),
    },
  } as unknown as Env;
  const c = settings.parse({});
  const anon = limiter(env, c, null, "00000041"),
    user = limiter(env, c, "u", "abc");
  await anon.entry("hub", "run_code");
  await anon.entry("bilibili", "bili_video", true);
  await anon.miss("bilibili");
  await user.entry("bilibili", "bili_frames");
  await user.entry("bilibili", "bili_frames", true);
  expect(calls.map(([k, checks]) => [k, checks.length])).toEqual([
    ["ip:1", 2],
    ["svc:bilibili", 1],
    ["user:u", 2],
    ["user:u", 1],
  ]);
});
it("validates each runtime row and expires the isolate cache", async () => {
  const all = vi.fn(async () => ({
    results: [
      { key: "user", value_json: '{"minute":0,"burst":1}' },
      { key: "aiDailyNeuronsCap", value_json: "0" },
      { key: "services", value_json: "{" },
    ],
  }));
  const db = { prepare: () => ({ all }) } as unknown as D1Database;
  vi.useFakeTimers();
  try {
    expect(await runtime(db)).toMatchObject({
      user: { minute: 1200 },
      aiDailyNeuronsCap: 0,
      services: {},
    });
    await runtime(db);
    expect(all).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(20001);
    await runtime(db);
    expect(all).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});
