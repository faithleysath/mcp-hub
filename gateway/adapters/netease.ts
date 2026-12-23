import { invoke } from "../../servers/netease-music";
import { client } from "../../servers/netease-music/client";
let musicProbe: { until: number; result: boolean } | undefined;
export async function musicHealth(signal: AbortSignal) {
  if (!musicProbe || musicProbe.until <= Date.now()) {
    const result = await client(signal)("search/defaultkeyword/get")
      .then(({ data }) => Boolean(data?.showKeyword || data?.realkeyword))
      .catch(() => false);
    musicProbe = { until: Date.now() + 60000, result };
  }
  return Response.json({ ok: musicProbe.result });
}
export async function netease(
  id: string | number,
  name: string,
  args: unknown,
  miss: () => Promise<void>,
  ctx: ExecutionContext,
  signal: AbortSignal,
) {
  const headers = new Headers();
  const result = await invoke(
    name,
    args,
    typeof caches === "undefined" ? undefined : caches.default,
    headers,
    miss,
    ctx,
    signal,
  );
  headers.set("X-MCP-Outcome", "isError" in result ? "tool_error" : "ok");
  return Response.json({ jsonrpc: "2.0", id, result }, { headers });
}
