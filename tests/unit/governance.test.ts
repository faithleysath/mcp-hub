import { it, expect, vi } from "vitest";
import { Windows, limiter } from "../../gateway/policy/limits";
import { scope } from "../../gateway/mcp/scope";
import { runtime, settings } from "../../gateway/policy/runtime";
import { hubTools, search, run } from "../../gateway/codemode";
import type { Env } from "../../gateway/router";
import { readFileSync } from "node:fs";
vi.mock("../../gateway/codemode/wasm", () => ({
  default: Reflect.construct(WebAssembly.Module, [
    readFileSync(
      "node_modules/@jitl/quickjs-wasmfile-release-sync/dist/emscripten-module.wasm",
    ),
  ]),
}));
it("unions services and qualified names, subtracts exclusions before maintenance", () => {
  const f: Parameters<typeof scope>[0] = {
    services: ["bilibili"],
    tools: ["tomato-novel.get_hot_search"],
    exclude: ["bilibili.bili_frames"],
  };
  expect(scope(f).allowed.size).toBe(15);
  expect(scope({ exclude: ["bilibili.bili_frames"] }).allowed.size).toBe(50);
  const a = scope(f, {
    bilibili: { enabled: false, maintenanceMessage: "offline" },
  });
  expect(JSON.stringify(hubTools(a))).not.toMatch(/bilibili|netease|offline/);
  expect(JSON.stringify(search({}, a))).not.toMatch(/bilibili|netease|offline/);
  expect(search({}, a).tools).toHaveLength(1);
  expect(hubTools(a)).toMatchObject({
    tools: [
      {
        description: expect.stringContaining("tomato-novel ("),
        inputSchema: { properties: { service: { enum: ["tomato-novel"] } } },
      },
      {
        description: expect.stringContaining(
          "return await hub.tomato_novel.get_hot_search({})",
        ),
      },
      {
        inputSchema: {
          properties: { service: { enum: ["hub", "tomato-novel"] } },
        },
      },
    ],
  });
});
it("omits empty enums when all tools are under maintenance", () => {
  const empty = scope(
    { services: ["bilibili"] },
    { bilibili: { enabled: false, maintenanceMessage: "offline" } },
  );
  const list = hubTools(empty).tools;
  expect(list[0].inputSchema.properties?.service).toMatchObject({ not: {} });
  expect(list[2].inputSchema.properties?.service).toMatchObject({
    enum: ["hub"],
  });
  expect(search({}, empty)).toEqual({
    tools: [],
    total: 0,
    notice: empty.notice,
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
    "return [Object.isFrozen(hub),Object.isFrozen(hub.tomato_novel),Object.isFrozen(hub.raw),Object.isFrozen(hub.raw.tomato_novel),Object.keys(hub.raw.tomato_novel)]",
  );
  expect(result.structuredContent.value).toEqual([
    true,
    true,
    true,
    true,
    ["get_hot_search"],
  ]);
  await expect(
    call("return hub.call('tomato_novel','get_categories')"),
  ).rejects.toThrow("TOOL_NOT_ALLOWED");
  await expect(
    call("return hub.call('bilibili','bili_frames')"),
  ).rejects.toThrow("Tool not allowed");
  for (const expr of [
    "hub.raw.bilibili.bili_frames()",
    "hub.tomato_novel.get_categories()",
    "hub.raw.call('tomato-novel','submit_feedback')",
    "hub.tomato_novel.submit_feedback({})",
  ]) {
    await expect(
      call("try{await " + expr + "}catch{}return 1"),
    ).rejects.toThrow(/not allowed|forbidden/);
  }
  await expect(
    call("try{await hub.tomato_novel.get_typo()}catch{}"),
  ).rejects.toThrow("UNKNOWN_TOOL");
  await expect(
    call("try{await hub.call('tomato-novel','get_typo')}catch{}"),
  ).rejects.toThrow("UNKNOWN_TOOL");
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
