import { expect, it, vi } from "vitest";
import { createRpcHandler, TransportFault } from "../../shared/mcp";
import { remote } from "../../gateway/adapters/bilibili";
import { manifest } from "../../servers/bilibili/manifest";
import { fail, Fault } from "../../servers/bilibili/upstream/failure";
import type { Api } from "../../servers/bilibili/upstream/client";
import { decode } from "../../servers/bilibili/upstream/client";
import gateway, { type Env } from "../../gateway/router";
import { creditDB } from "./credit-fixture";

const fetcher = vi.fn<Api>();
const handle = createRpcHandler<Api>(manifest, { fail });
function rejected(raw: string) {
  try {
    decode(raw, "/test");
  } catch (e) {
    return e as Error;
  }
  throw Error("expected failure");
}

it.each([
  [new Fault("Service unavailable", 502), true],
  ...[412, -352, -500, -1200, -509, -799, -412, 429].map(
    (code) => [rejected(JSON.stringify({ code })), true] as const,
  ),
  [rejected("<html>"), true],
  [rejected("{"), true],
  [rejected('{"code":0,"data":{"v_voucher":"x"}}'), true],
  [new TransportFault(429), true],
  [{ error: "Try later", status: 503 }, true],
  [{ error: "Try later", code: 429 }, true],
  [{ error: "Try later", retryable: true }, true],
  [{ error: "502 legacy" }, false],
  [new Fault("502 misleading prefix", -404), false],
] as const)(
  "settles Bilibili errors by metadata: %j",
  async (failure, refund) => {
    const db = creditDB();
    const env = {
      DB: db,
      IP_SALT: "test",
      BILIBILI_ORIGIN_KEY: "fixture",
      EDGE_IP_GUARD: { limit: async () => ({ success: true }) },
      EVENTS: { writeDataPoint: vi.fn() },
    } as unknown as Env;
    const origin = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async (url, init) => {
        if (failure instanceof Error) {
          return handle(
            new Request(url, init),
            vi.fn<Api>().mockRejectedValueOnce(failure),
          );
        }
        return Response.json(
          {
            jsonrpc: "2.0",
            id: 1,
            result: {
              isError: true,
              content: [{ type: "text", text: JSON.stringify(failure) }],
            },
          },
          { headers: { "X-MCP-Outcome": "tool_error" } },
        );
      });
    try {
      const res = await gateway.fetch(
        new Request("https://mcp.isok.dev/mcp/bilibili", {
          method: "POST",
          headers: { "MCP-Protocol-Version": "2025-11-25" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: "search", arguments: { query: "test" } },
          }),
        }),
        env,
        { waitUntil: () => {} } as unknown as ExecutionContext,
      );
      expect(res.status).toBe(failure instanceof TransportFault ? 429 : 200);
      expect(origin).toHaveBeenCalledOnce();
      const used = (
        await db.prepare("SELECT used FROM ip_windows").all<{ used: number }>()
      ).results[0].used;
      expect(used === 0).toBe(refund);
      if (failure instanceof Fault && refund) {
        expect(res.headers.get("X-MCP-Outcome")).toBe("tool_error");
        const result = (await res.json<any>()).result;
        expect(JSON.parse(result.content[0].text).retryable).toBe(true);
        expect(
          (await db.prepare("SELECT * FROM credit_holds").all()).results,
        ).toHaveLength(0);
      }
    } finally {
      origin.mockRestore();
    }
  },
);
function call(name: string, args: object = {}) {
  return handle(
    new Request("http://internal/mcp", {
      method: "POST",
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 0,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    }),
    fetcher,
  );
}
it("never dispatches gateway extensions or extra arguments to the origin", async () => {
  for (const r of [
    await call("get_frames", { video: "av1", timestamps: [0] }),
    await call("get_popular", { unexpected: true }),
  ]) {
    expect(r.headers.get("X-MCP-Outcome")).toBe("tool_error");
    expect(await r.json()).toMatchObject({ id: 0, result: { isError: true } });
  }
  expect(fetcher).not.toHaveBeenCalled();
});
it("maps typed backpressure, not error message prefixes, to HTTP 429", async () => {
  fetcher.mockRejectedValueOnce(new TransportFault(429, "busy"));
  const busy = await call("get_hot_search");
  expect(busy.status).toBe(429);
  expect(busy.headers.get("X-MCP-Outcome")).toBe("busy");
  fetcher.mockRejectedValueOnce(new Error("429 not a transport error"));
  expect((await call("get_popular")).status).toBe(200);
  fetcher.mockRejectedValueOnce(new DOMException("timeout", "TimeoutError"));
  const timeout = await call("get_popular");
  expect(timeout.headers.get("X-MCP-Outcome")).toBe("tool_error");
  expect((await timeout.json<any>()).result).not.toHaveProperty("outcome");
});

it("forwards Retry-After and busy from the Bilibili RPC handler", async () => {
  const tool = "search";
  const data = {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: tool, arguments: { query: "test" } },
  };
  fetcher.mockRejectedValueOnce(new TransportFault(429, "busy", "BUSY", 247));
  const origin = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation((url, init) => handle(new Request(url, init), fetcher));
  try {
    const response = await remote(new AbortController().signal, "fixture", {
      data,
      body: new TextEncoder().encode(JSON.stringify(data)),
      id: data.id,
      tool,
      ctx: {} as ExecutionContext,
      miss: async () => {},
    });
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("247");
    expect(response.headers.get("X-MCP-Outcome")).toBe("busy");
  } finally {
    origin.mockRestore();
  }
});
