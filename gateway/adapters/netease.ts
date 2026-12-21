import { invoke } from "../../servers/netease-music";
export { handleRpc } from "../../servers/netease-music";
export async function netease(
  id: string | number,
  name: string,
  args: unknown,
  miss: () => Promise<void>,
) {
  const headers = new Headers();
  const result = await invoke(
    name,
    args,
    typeof caches === "undefined" ? undefined : caches.default,
    headers,
    miss,
  );
  headers.set("X-MCP-Outcome", "isError" in result ? "tool_error" : "ok");
  return Response.json({ jsonrpc: "2.0", id, result }, { headers });
}
