import { createRpcHandler, TransportFault } from "../../shared/mcp";
import { fail } from "./tools";
import { manifest } from "./manifest";
import { WasmNovelClient } from "./wasm-client";
import { setWasmStorage, setSignal, initWasm } from "./wasm-core";
import { Busy, Expired, serialize, metrics } from "./guard";

export default {
  async fetch(request: Request, env: { TOMATO_NOVEL_CONFIG: KVNamespace }) {
    const stats = metrics();
    const acquireWasm = async <T>(fn: () => Promise<T>): Promise<T> => {
      try {
        return await serialize(
          request.signal,
          async (signal) => {
            setSignal(signal, stats);
            setWasmStorage(env.TOMATO_NOVEL_CONFIG);
            return fn();
          },
          27000,
          stats,
        );
      } catch (e) {
        throw new TransportFault(
          e instanceof Busy ? 429 : e instanceof Expired ? 504 : 502,
        );
      }
    };
    const cacheEnabled = typeof env.TOMATO_NOVEL_CONFIG?.get === "function";
    const client = new WasmNovelClient({
      signal: request.signal,
      cacheEnabled,
      acquireWasm,
    });
    const handle = createRpcHandler<WasmNovelClient>(manifest, {
      fail,
      async health() {
        try {
          await initWasm();
          return Response.json({ ok: true, check: "readiness" });
        } catch {
          return Response.json(
            { ok: false, check: "readiness" },
            { status: 503 },
          );
        }
      },
      async aroundCall(tool, run) {
        if (tool.meta?.wasm === false) return run();
        return acquireWasm(async () => {
          client.locked = true;
          try {
            return await run();
          } finally {
            client.locked = false;
          }
        });
      },
    });
    const response = await handle(request, client);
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
