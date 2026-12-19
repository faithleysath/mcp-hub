import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { createNovelSoundServer, fail } from "./server";
import { ToolError } from "./normalize";
import { WasmNovelClient } from "./wasm-client";
import { setWasmStorage, setSignal, initWasm } from "./wasm-core";
import { Busy, Expired, serialize, metrics } from "./guard";

export default {
  async fetch(request: Request, env: { TOMATO_NOVEL_CONFIG: KVNamespace }) {
    const path = new URL(request.url).pathname;
    if (path === "/health") {
      try {
        await initWasm();
        return Response.json({ ok: true, check: "readiness" });
      } catch {
        return Response.json(
          { ok: false, check: "readiness" },
          { status: 503 },
        );
      }
    }
    if (path !== "/mcp" || request.method !== "POST")
      return new Response(null, { status: 404 });
    const rpc = await request.json<{
      method: string;
      id?: number | string;
      params?: { name?: string };
    }>();
    const needsWasm =
      rpc.method === "tools/call" &&
      rpc.params?.name !== "list_read_apis" &&
      rpc.params?.name !== "resolve_link";
    const stats = metrics();
    let outcome = "ok";
    async function handle(signal: AbortSignal) {
      if (needsWasm) {
        setSignal(signal, stats);
        setWasmStorage(env.TOMATO_NOVEL_CONFIG);
      }
      const server = createNovelSoundServer(new WasmNovelClient());
      const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      // Inspect the SDK message before serialization, including input validation failures.
      const send = transport.send.bind(transport);
      transport.send = (message, options) => {
        if ("error" in message) outcome = "error";
        if ("result" in message && message.result.isError === true) {
          outcome = "tool_error";
          const content = message.result.content;
          if (!Array.isArray(content) || !content[0]?.text?.startsWith("{"))
            message.result = fail(
              new ToolError(
                "invalid_arguments",
                "工具或参数无效",
                "按 tools/list 核对工具名、分类、分页和 ID（长 ID 请传字符串）",
              ),
            );
        }
        return send(message, options);
      };
      try {
        await server.connect(transport);
        return await transport.handleRequest(request, { parsedBody: rpc });
      } finally {
        await server.close();
      }
    }
    let response: Response;
    try {
      response = await (needsWasm
        ? serialize(request.signal, handle, 27000, stats)
        : handle(request.signal));
      if (!response.ok) outcome = "error";
    } catch (e) {
      const status = e instanceof Busy ? 429 : e instanceof Expired ? 504 : 502;
      outcome = status === 429 ? "busy" : status === 504 ? "timeout" : "error";
      response = Response.json(
        {
          jsonrpc: "2.0",
          id: rpc.id ?? null,
          error: { code: -32000, message: outcome },
        },
        { status, headers: status === 429 ? { "Retry-After": "10" } : {} },
      );
    }
    response.headers.set("X-MCP-Outcome", outcome);
    response.headers.set("X-MCP-Queue-Ms", String(stats.queueMs));
    response.headers.set("X-MCP-Exec-Ms", String(stats.execMs));
    response.headers.set(
      "X-MCP-Kv-Err",
      stats.readsFailed + "," + stats.writesFailed,
    );
    response.headers.set("X-MCP-Oversized", String(stats.oversized));
    return response;
  },
};
