import { catalog, type Entry } from "../../../catalog";
import { boundedBody } from "../../../shared/body";
import { handshake } from "../codemode";
import { resolveTools } from "./registry";

export async function authenticatedRpc(
  r: Request,
  tools: ReturnType<typeof resolveTools>,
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
    const hit = tools.find((t) => t.public.name === params?.name);
    if (hit)
      return invoke(
        catalog.find((e) => e.slug === hit.service)!,
        id,
        hit.qualified,
        hit.tool,
        params.arguments ?? {},
      );
  }
  const result =
    method === "tools/list"
      ? { tools: tools.map((t) => t.public) }
      : handshake(method, params?.protocolVersion);
  return Response.json({
    jsonrpc: "2.0",
    id,
    ...(result
      ? { result }
      : { error: { code: -32601, message: "Unknown method or tool" } }),
  });
}
