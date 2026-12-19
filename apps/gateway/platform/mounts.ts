import index from "../../../build/discovery.json";
import { catalog, type Entry } from "../../../catalog";
import { boundedBody } from "../../../shared/body";
import { handshake } from "../codemode";

const starter = [
  ["tomato-novel", "get_hot_search"],
  ["tomato-novel", "get_book_detail"],
  ["bilibili", "bili_hot_search"],
  ["bilibili", "bili_video"],
].map(([service, tool]) => {
  const spec = index.find((t) => t.service === service && t.name === tool);
  if (!spec) throw Error("Missing starter tool: " + tool);
  const { description, inputSchema, title } = spec;
  return {
    service,
    tool,
    public: {
      name: service.replaceAll("-", "_") + "__" + tool,
      title,
      description,
      inputSchema,
    },
  };
});
export async function starterRpc(
  r: Request,
  invoke: (
    entry: Entry,
    id: string | number,
    name: string,
    tool: string,
    args: unknown,
  ) => Promise<Response>,
) {
  if (r.method !== "POST") return new Response(null, { status: 405 });
  const bytes = await boundedBody(r, 65536);
  let msg;
  try {
    msg = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return new Response(null, { status: 400 });
  }
  if (msg?.jsonrpc !== "2.0" || typeof msg.method !== "string")
    return new Response(null, { status: 400 });
  const { id, method, params } = msg;
  if (id === undefined && method.startsWith("notifications/"))
    return new Response(null, { status: 202 });
  if (typeof id !== "number" && typeof id !== "string")
    return new Response(null, { status: 400 });
  if (method === "tools/call") {
    const hit = starter.find((t) => t.public.name === params?.name);
    if (hit)
      return invoke(
        catalog.find((e) => e.slug === hit.service)!,
        id,
        hit.public.name,
        hit.tool,
        params.arguments ?? {},
      );
  }
  const result =
    method === "tools/list"
      ? { tools: starter.map((t) => t.public) }
      : handshake(method, params?.protocolVersion);
  return Response.json({
    jsonrpc: "2.0",
    id,
    ...(result
      ? { result }
      : { error: { code: -32601, message: "Unknown method or tool" } }),
  });
}
