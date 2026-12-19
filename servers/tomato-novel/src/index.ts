import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { createNovelSoundServer } from "./server";
import { WasmNovelClient } from "./wasm-client";
import { setWasmStorage, setSignal, wasmHealth } from "./wasm-core";
import { Busy, Expired, serialize } from "./guard";
export default {
  async fetch(request: Request, env: { TOMATO_NOVEL_CONFIG: KVNamespace }) {
    const path = new URL(request.url).pathname;
    if (path != "/health" && (path != "/mcp" || request.method !== "POST"))
      return new Response(null, { status: 404 });
    const rpc =
      path === "/mcp"
        ? await request.json<{ method: string; id?: number | string }>()
        : null;
    async function handle(signal: AbortSignal) {
      if (!rpc || rpc.method === "tools/call") {
        setSignal(signal);
        setWasmStorage(env.TOMATO_NOVEL_CONFIG);
      }
      if (!rpc) {
        const h = await wasmHealth();
        return Response.json({ ok: h.ok }, { status: h.ok ? 200 : 503 });
      }
      const server = createNovelSoundServer(new WasmNovelClient(), undefined, {
        shuqi: false,
      });
      const transport = new WebStandardStreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      try {
        await server.connect(transport);
        return await transport.handleRequest(request, { parsedBody: rpc });
      } finally {
        await server.close();
      }
    }
    try {
      return await (!rpc || rpc.method === "tools/call"
        ? serialize(request.signal, handle)
        : handle(request.signal));
    } catch (e) {
      const status = e instanceof Busy ? 429 : e instanceof Expired ? 504 : 502;
      return Response.json(
        {
          jsonrpc: "2.0",
          id: rpc?.id ?? null,
          error: {
            code: -32000,
            message:
              status === 429
                ? "Busy"
                : status === 504
                  ? "Timeout"
                  : "Service unavailable",
          },
        },
        { status, headers: status === 429 ? { "Retry-After": "10" } : {} },
      );
    }
  },
};
