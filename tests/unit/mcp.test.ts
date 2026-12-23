import { expect, it, vi } from "vitest";
import { createRpcHandler, TransportFault } from "../../shared/mcp";
import { remote } from "../../gateway/adapters/bilibili";
import { manifest } from "../../servers/bilibili/manifest";
import { fail } from "../../servers/bilibili/tools";
import { Fault, type api } from "../../servers/bilibili/upstream";
import gateway, { type Env } from "../../gateway/router";
import { creditDB } from "./credit-fixture";

const fetcher = vi.fn<typeof api>();
const handle = createRpcHandler<typeof api>(manifest, { fail });

it.each([
  [new Fault("Service unavailable", 502), true],
  [new TransportFault(429), true],
  [{ error: "Try later", status: 503 }, true],
  [{ error: "Try later", code: 429 }, true],
  [{ error: "Try later", retryable: true }, true],
  [{ error: "502 legacy" }, true],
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
            vi.fn<typeof api>().mockRejectedValueOnce(failure),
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
            params: { name: "bili_search", arguments: { keyword: "test" } },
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
    await call("bili_frames", { video: "av1", timestamps: [0] }),
    await call("bili_popular", { unexpected: true }),
  ]) {
    expect(r.headers.get("X-MCP-Outcome")).toBe("tool_error");
    expect(await r.json()).toMatchObject({ id: 0, result: { isError: true } });
  }
  expect(fetcher).not.toHaveBeenCalled();
});
it("maps typed backpressure, not error message prefixes, to HTTP 429", async () => {
  fetcher.mockRejectedValueOnce(new TransportFault(429, "busy"));
  const busy = await call("bili_hot_search");
  expect(busy.status).toBe(429);
  expect(busy.headers.get("X-MCP-Outcome")).toBe("busy");
  fetcher.mockRejectedValueOnce(new Error("429 not a transport error"));
  expect((await call("bili_popular")).status).toBe(200);
  fetcher.mockRejectedValueOnce(new DOMException("timeout", "TimeoutError"));
  const timeout = await call("bili_popular");
  expect(timeout.headers.get("X-MCP-Outcome")).toBe("timeout");
  expect((await timeout.json<any>()).result).not.toHaveProperty("outcome");
});

it("forwards Retry-After and busy from the Bilibili RPC handler", async () => {
  const tool = "bili_search";
  const data = {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: tool, arguments: { keyword: "test" } },
  };
  fetcher.mockRejectedValueOnce(new TransportFault(429));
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
    expect(response.headers.get("Retry-After")).toBe("10");
    expect(response.headers.get("X-MCP-Outcome")).toBe("busy");
  } finally {
    origin.mockRestore();
  }
});
