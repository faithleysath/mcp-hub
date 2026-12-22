import { expect, it, vi } from "vitest";
import { createRpcHandler, TransportFault } from "../../shared/mcp";
import { manifest } from "../../servers/bilibili/manifest";
import { fail } from "../../servers/bilibili/tools";
import type { api } from "../../servers/bilibili/upstream";

const fetcher = vi.fn<typeof api>();
const handle = createRpcHandler<typeof api>(manifest, { fail });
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
