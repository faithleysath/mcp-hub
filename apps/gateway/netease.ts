import { invoke } from "../../servers/netease-music";
import { tools } from "../../servers/netease-music/tools";

// Mirror the inline server's normalized key; pin the validated hit through invoke.
export async function netease(
  id: string | number,
  name: string,
  args: unknown,
  miss: () => Promise<void>,
) {
  const tool = tools.find((t) => t.schema.name === name);
  const input = tool?.input.safeParse(args);
  let hit: Response | undefined;
  if (tool && input?.success) {
    const version =
      name === "netease_album" || name === "netease_lyrics" ? "v2" : "v1";
    const key =
      "https://mcp.isok.dev/_cache/netease/" +
      version +
      "/" +
      name +
      "?args=" +
      encodeURIComponent(JSON.stringify(input.data));
    if (typeof caches !== "undefined") {
      const row = await caches.default.match(key).catch(() => undefined);
      if (
        row &&
        tool.output.safeParse(
          await row
            .clone()
            .json()
            .catch(() => null),
        ).success
      )
        hit = row;
    }
    if (!hit) await miss();
  }
  const headers = new Headers();
  const result = await invoke(
    name,
    args,
    {
      match: async () => hit,
      put: (k, v) =>
        typeof caches === "undefined"
          ? Promise.resolve()
          : caches.default.put(k, v),
    },
    headers,
  );
  headers.set("X-MCP-Outcome", "isError" in result ? "tool_error" : "ok");
  return Response.json({ jsonrpc: "2.0", id, result }, { headers });
}
