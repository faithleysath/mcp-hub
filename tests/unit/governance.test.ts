import { it, expect, vi } from "vitest";

import { originPrice } from "../../shared/policy";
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
    exclude: ["bilibili.get_frames"],
  };
  expect(scope(f).allowed.size).toBe(15);
  expect(scope({ exclude: ["bilibili.get_frames"] }).allowed.size).toBe(73);
  const a = scope(f, {
    bilibili: { enabled: false, maintenanceMessage: "offline" },
  });
  expect(JSON.stringify(hubTools(a))).not.toMatch(/bilibili|netease|offline/);
  expect(JSON.stringify(search({}, a))).not.toMatch(/bilibili|netease|offline/);
  expect(search({}, a).items).toHaveLength(1);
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
    items: [],
    limit: 20,
    returned: 0,
    cursor: null,
    next_cursor: null,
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
    call("return hub.call('tomato_novel','list_categories')"),
  ).rejects.toThrow("TOOL_NOT_ALLOWED");
  await expect(
    call("return hub.call('bilibili','get_frames')"),
  ).rejects.toThrow("Tool not allowed");
  for (const expr of [
    "hub.raw.bilibili.get_frames()",
    "hub.tomato_novel.list_categories()",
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

it("ignores legacy AI rows without losing other runtime settings", async () => {
  const legacy = {
    ipLimit: 77,
    publicDaily: 3000,
    publicHourly: 400,
    guaranteedDaily: 6000,
    extendedDaily: 100000,
    anonFreeAiEnabled: false,
  };
  const results = Object.entries(legacy).map(([key, value]) => ({
    key,
    value_json: JSON.stringify(value),
  }));
  const db = {
    prepare: () => ({ all: async () => ({ results }) }),
  } as unknown as D1Database;
  expect(await runtime(db)).toEqual({
    ...settings.parse({}),
    ipLimit: 77,
    freeDaily: 9000,
    paidDaily: 50000,
  });
});

it("keeps ordinary qualified prices when stale or invalid entries coexist", async () => {
  const value_json = JSON.stringify({
    bili_search: 8,
    "bilibili.search": 12,
    "netease-music.search": 7,
    "bilibili.get_frames": 3,
    "bilibili.missing": 5,
    "bilibili.get_user": -1,
  });
  const db = {
    prepare: () => ({
      all: async () => ({ results: [{ key: "overrides", value_json }] }),
    }),
  } as unknown as D1Database;
  const config = await runtime(db);
  expect(config.overrides).toEqual({
    "bilibili.search": 12,
    "netease-music.search": 7,
  });
  expect(originPrice(config, "bilibili", "search")).toBe(12);
  expect(originPrice(config, "netease-music", "search")).toBe(7);
});
it("validates each runtime row and expires the isolate cache", async () => {
  const all = vi.fn(async () => ({
    results: [
      { key: "ipLimit", value_json: "-1" },
      { key: "paidDaily", value_json: "0" },
      { key: "services", value_json: "{" },
    ],
  }));
  const db = { prepare: () => ({ all }) } as unknown as D1Database;
  vi.useFakeTimers();
  try {
    expect(await runtime(db)).toMatchObject({
      ipLimit: 500,
      paidDaily: 0,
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
