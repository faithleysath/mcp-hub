import { invoke } from "../../servers/netease-music/invoke";
export async function netease(
  id: string | number,
  name: string,
  args: unknown,
  ctx: ExecutionContext,
  signal: AbortSignal,
) {
  const headers = new Headers();
  const result = await invoke(
    name,
    args,
    typeof caches === "undefined" ? undefined : caches.default,
    headers,
    ctx,
    signal,
  );
  headers.set("X-MCP-Outcome", "isError" in result ? "tool_error" : "ok");
  return Response.json({ jsonrpc: "2.0", id, result }, { headers });
}
