import { toToolSchema } from "../../shared/mcp";
import { creditDB } from "./credit-fixture";
import { it, expect, vi, afterEach } from "vitest";
import Ajv from "ajv/dist/2020";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import gateway, { type Env } from "../../gateway/router";
import { rpc } from "../../servers/bilibili";
import { invoke, tools, resolve, danmaku } from "../../servers/bilibili/tools";
const schemas = tools.map(toToolSchema);
import { Queue, Fault } from "../../servers/bilibili/upstream";
const cases: Record<string, object> = {
  resolve_link: { input: "BV1xx411c7mD?p=2" },
  search: { query: "测试" },
  get_hot_search: {},
  get_popular: {},
  get_video: { video: 170001, include_tags: true },
  get_related: { video: "av170001" },
  get_comments: { aid: 170001 },
  get_danmaku: { cid: 1 },
  get_user: { uid: 2, include_stats: true, include_profile: true },
  get_season: { ss: 282 },
  list_live_areas: {},
  get_live_room: { room: 6, include_master: true },
};
const ajv = new Ajv({ strict: false });
for (const [key, args] of Object.entries(cases))
  it(key + " normal / nullable / long / error", async () => {
    const name = key;
    const schema = schemas.find((x) => x.name === name)!;
    const validate = ajv.compile(schema.outputSchema);
    for (const s of ["正常", null, "字".repeat(10000)]) {
      const item = {
        title: s,
        author: s,
        content: { message: s },
        tag_name: s,
        keyword: s,
        name: s,
        part: s,
        uid: 1,
        room_id: 1,
        aid: 1,
        cid: 2,
      };
      const list = [item];
      const data = {
        ...item,
        list,
        episodes: list,
        result: list,
        replies: list,
        pages: list,
        trending: { list },
        card: { sign: s },
        description: s,
      };
      const result = await invoke(
        name,
        key === "resolve_link" && s !== "正常" ? { input: s } : args,
        async (p) =>
          p.endsWith(".xml")
            ? '<i><d p="1,1,1">弹幕</d></i>'
            : /related|getList|tag/.test(p)
              ? list
              : data,
      );
      const json = JSON.parse(result.content[0].text);
      if (key === "resolve_link" && s !== "正常") {
        expect(result).toHaveProperty("isError", true);
        continue;
      }
      expect(result).not.toHaveProperty("isError");
      expect(validate(json)).toBe(true);
      expect(result).toHaveProperty("structuredContent", json);
      expect(result.content[0].text.length).toBeLessThan(5000);
    }
    const bad = await invoke(
      name,
      key === "resolve_link" ? { input: "https://b23.tv/abc" } : args,
      async () => {
        throw new Fault("Rate limited", -352);
      },
    );
    expect(bad).toHaveProperty("isError", true);
    expect(bad).not.toHaveProperty("structuredContent");
  });
it.each([
  ["ep123", { ep: "123" }],
  [
    "https://www.bilibili.com/video/BV1xx411c7mD?p=2",
    { bvid: "BV1xx411c7mD", part: 2 },
  ],
] as const)(
  "projects resolve_link outputs through invoke: %s",
  async (input, expected) => {
    const result = await invoke("resolve_link", { input }, async () => {
      throw Error("offline");
    });
    expect(result).toHaveProperty(
      "structuredContent",
      expect.objectContaining(expected),
    );
    expect(JSON.parse(result.content[0].text)).toMatchObject(expected);
  },
);
it("uses the upstream user search enum", async () => {
  let type;
  const result = await invoke(
    "search",
    { query: "作者", type: "user" },
    async (_, params) => {
      type = params.search_type;
      return { result: [{ mid: 1, uname: "作者" }] };
    },
  );
  expect(type).toBe("bili_user");
  expect(result).toHaveProperty("structuredContent.items.0.id", "1");
});
it("offline IDs, pagination and no external XML entities", () => {
  expect(resolve("https://www.bilibili.com/video/BV1xx411c7mD?p=3")).toEqual({
    bvid: "BV1xx411c7mD",
    part: 3,
  });
  for (const k of ["uid", "cid", "ep", "ss", "md", "room", "fid"])
    expect(resolve(k + "1")).toEqual({ [k]: "1" });
  expect(() => danmaku("<!DOCTYPE i SYSTEM 'file:///invalid'>", {})).toThrow();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const limit = { limit: async () => ({ success: true }) };
const events = vi.fn();
const env = {
  EDGE_IP_GUARD: limit,
  DB: creditDB(),
  IP_SALT: "test",
  EVENTS: { writeDataPoint: events },
  BILIBILI_ORIGIN_KEY: "test",
} as unknown as Env;
const ctx = { waitUntil: (p: Promise<unknown>) => void p } as ExecutionContext;
const url = "https://mcp.isok.dev/mcp/bilibili";
const send = (data: any) =>
  gateway.fetch(
    new Request(url, {
      method: "POST",
      body: JSON.stringify(data),
      headers: {
        Cookie: "ignore",
        "X-Fake": "ignore",
      },
    }),
    env,
    ctx,
  );
it("official SDK handshake and resolver through fixed gateway", async () => {
  vi.stubGlobal("fetch", async (u: string, init: any) => {
    expect(u).toBe("https://bili-origin.isok.dev/mcp");
    expect(init.redirect).toBe("manual");
    expect(Object.keys(init.headers).sort()).toEqual([
      "Authorization",
      "Content-Type",
    ]);
    return rpc(JSON.parse(new TextDecoder().decode(init.body)));
  });
  const client = new Client({ name: "sdk", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), {
      fetch: async (input, init) =>
        gateway.fetch(new Request(String(input), init as any), env, ctx) as any,
    }),
  );
  const { tools } = await client.listTools();
  expect(tools).toHaveLength(16);
  expect(tools.filter((t) => t.outputSchema)).toHaveLength(16);
  expect(
    (
      await client.callTool({
        name: "resolve_link",
        arguments: { input: "av170001" },
      })
    ).structuredContent,
  ).toMatchObject({ aid: "170001" });
  await client.close();
});
it("cache stores only result, restores current id and records events", async () => {
  const map = new Map();
  vi.stubGlobal("caches", {
    default: {
      match: async (k: string) => map.get(k)?.clone(),
      put: async (k: string, v: Response) => map.set(k, v),
    },
  });
  const origin = vi.fn(async () =>
    Response.json({ jsonrpc: "2.0", id: 41, result: { content: [] } }),
  );
  vi.stubGlobal("fetch", origin);
  events.mockClear();
  for (const id of [41, 42]) {
    const res = await send({
      method: "tools/call",
      params: { name: "get_popular" },
      id,
      jsonrpc: "2.0",
    });
    expect(res.headers.get("X-MCP-Cache")).toBe(id === 41 ? "miss" : "hit");
    expect(await res.json()).toHaveProperty("id", id);
  }
  expect(await [...map.values()][0].json()).toEqual({ content: [] });
  expect(origin).toHaveBeenCalledTimes(1);
  expect(events).toHaveBeenCalledTimes(2);
});
it("queue concurrency, spacing, saturation", async () => {
  vi.useFakeTimers();
  const q = new Queue(),
    signal = new AbortController().signal;
  const starts: number[] = [];
  const p = Array.from({ length: 17 }, () =>
    q.run(async () => {
      starts.push(Date.now());
      await new Promise((r) => setTimeout(r, 1500));
    }, signal),
  );
  await expect(q.run(async () => 1, signal)).rejects.toThrow("429");
  await vi.advanceTimersByTimeAsync(1499);
  expect(starts).toHaveLength(3);
  await vi.runAllTimersAsync();
  await Promise.all(p);
  starts
    .slice(1)
    .forEach((t, i) => expect(t - starts[i]).toBeGreaterThanOrEqual(350));
});
it("does not try a fallback after a hot search risk block", async () => {
  for (const code of [412, -352]) {
    const fetcher = vi
      .fn()
      .mockRejectedValue(new Fault("Rate limited; retry later", code));
    const result = await invoke("get_hot_search", {}, fetcher);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(JSON.parse(result.content[0].text)).toMatchObject({
      code: "RATE_LIMITED",
    });
  }
});
it("rolling minute and cooldown", async () => {
  vi.useFakeTimers();
  const q = new Queue(),
    signal = new AbortController().signal;
  const start = Date.now();
  for (let i = 0; i < 101; i++) {
    const p = q.run(async () => 1, signal);
    await vi.runAllTimersAsync();
    await p;
  }
  expect(Date.now() - start).toBeGreaterThanOrEqual(60000);
  for (const code of [412, -352, 412]) {
    const p = expect(
      q.run(async () => {
        throw code === 412
          ? new Fault("blocked", code)
          : new Fault("blocked", code);
      }, signal),
    ).rejects.toThrow("blocked");
    await vi.runAllTimersAsync();
    await p;
  }
  await expect(q.run(async () => 1, signal)).rejects.toThrow("429");
  await vi.advanceTimersByTimeAsync(300000);
  expect(await q.run(async () => 1, signal)).toBe(1);
});
