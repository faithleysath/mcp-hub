import { catalog, type Entry } from "../../../catalog";
import { boundedBody } from "../../../shared/body";
import { handshake } from "../codemode";
import type { Env } from "../index";
import { devices } from "./devices";
import { ledger } from "./quota";
import { egressFetch, invoke as callDevice } from "./egress";
import { personal, personalTools } from "../../../servers/bilibili/personal";
import { object, size } from "../../../shared/device";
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
  return rpc(r, tools, (hit, id, args) =>
    invoke(
      catalog.find((e) => e.slug === hit.service)!,
      id,
      hit.qualified,
      hit.tool,
      args,
    ),
  );
}
export async function personalRpc(
  r: Request,
  env: Env,
  user: string,
  key: string,
) {
  const list = await devices(env, user);
  const local = key === "private";
  const tools = local
    ? list.flatMap((d) =>
        d.tools.map((t) => ({
          device: d.id,
          tool: t.name,
          public: { ...t, name: d.id + "__" + t.name },
        })),
      )
    : personalTools.map((t) => ({ device: "", tool: t.name, public: t }));
  return rpc<(typeof tools)[number]>(r, tools, async (hit, id, args) => {
    try {
      let result;
      if (local)
        result = await callDevice(env, user, hit.device, {
          kind: "mcp",
          name: hit.tool,
          args: object.parse(args),
        });
      else {
        const online = await ledger<string[]>(env, user, { op: "online" });
        const d = list.find((d) => d.bilibili && online.includes(d.id));
        if (!d) throw Error("DEVICE_OFFLINE");
        const data = await personal(
          hit.tool,
          args,
          egressFetch(env, user, d.id),
        );
        const text = JSON.stringify(data);
        if (size(text) > 1048576) throw Error("LIMIT");
        result = { content: [{ type: "text", text }] };
      }
      return Response.json({ jsonrpc: "2.0", id, result });
    } catch (e) {
      const message =
        e instanceof Error &&
        /^(DEVICE_OFFLINE|DEVICE_TIMEOUT|NOT_PUBLISHED|NO_SUBTITLE|LIMIT)$/.test(
          e.message,
        )
          ? e.message
          : "DEVICE_ERROR";
      return Response.json({
        jsonrpc: "2.0",
        id,
        error: { code: -32000, message },
      });
    }
  });
}
async function rpc<T extends { public: { name: string } }>(
  r: Request,
  tools: T[],
  dispatch: (hit: T, id: string | number, args: unknown) => Promise<Response>,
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
    if (hit) return dispatch(hit, id, params.arguments ?? {});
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
