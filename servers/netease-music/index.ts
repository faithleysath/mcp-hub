import { client, Failure } from "./client.ts";
import { tools, schemas } from "./tools.ts";

type Store = Pick<Cache, "match" | "put">;
const content = (value: unknown) => [
  { type: "text", text: JSON.stringify(value) },
];
function size(value: unknown) {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}

function fit(data: Record<string, any>, offset: number) {
  const result = { structuredContent: data, content: content(data) };
  // MCP 同时携带文本和结构化数据，按序列化后的实际字节数分页。
  while (size(result) > 32 * 1024 - 256) {
    const rows =
      data.lines ??
      data.charts ??
      (data.type ? data.results : null) ??
      data.comments ??
      (data.track_count !== undefined && !data.missing_ids?.length
        ? data.songs
        : null);
    if (
      !rows ||
      Math.max(rows.length, data.translation_lines?.length ?? 0) <= 1
    )
      throw new Failure("结果超过 32 KiB，请缩小查询范围");
    const n = Math.floor(
      Math.max(rows.length, data.translation_lines?.length ?? 0) / 2,
    );
    rows.splice(n);
    data.translation_lines?.splice(n);
    data.next_offset = offset + n;
    result.content = content(data);
  }
  return result;
}

async function execute(
  name: string,
  args: unknown,
  cache: Store | undefined,
  signal: AbortSignal,
  headers?: Headers,
  beforeOrigin?: () => Promise<void>,
) {
  const tool = tools.find((t) => t.schema.name === name);
  if (!tool) throw new Failure("未知工具");
  const parsed = tool.input.safeParse(args);
  if (!parsed.success)
    throw new Failure("参数无效，请检查十进制字符串 ID、类型和分页范围");
  const input = parsed.data;
  const version =
    name === "netease_album" || name === "netease_lyrics" ? "v2" : "v1";
  const key =
    `https://mcp.isok.dev/_cache/netease/${version}/` +
    name +
    "?args=" +
    encodeURIComponent(JSON.stringify(input));
  const hit = await cache?.match(key).catch(() => undefined);
  const cached =
    hit && tool.output.safeParse(await hit.json().catch(() => null));
  if (!cached?.success) {
    await beforeOrigin?.();
    signal.throwIfAborted();
  }
  const data = cached?.success
    ? cached.data
    : tool.output.parse(await tool.run(input, client(signal)));
  const result = fit(data, "offset" in input ? Number(input.offset) : 0);
  if (cache && !cached?.success && !signal.aborted)
    await cache
      .put(
        key,
        Response.json(data, {
          headers: { "Cache-Control": "public, max-age=" + tool.ttl },
        }),
      )
      .catch(() => {});
  if (cache) headers?.set("X-MCP-Cache", cached?.success ? "hit" : "miss");
  return result;
}

export async function invoke(
  name: string,
  args: unknown,
  cache?: Store,
  headers?: Headers,
  beforeOrigin?: () => Promise<void>,
) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Failure("工具调用超过 10 秒"));
      controller.abort();
    }, 10000);
  });
  try {
    return await Promise.race([
      execute(name, args, cache, controller.signal, headers, beforeOrigin),
      timeout,
    ]);
  } catch (e) {
    if (e instanceof Error && "retry" in e) throw e;
    return {
      isError: true,
      content: content({
        error: e instanceof Failure ? e.message : "网易云响应格式无效",
      }),
    };
  } finally {
    clearTimeout(timer!);
  }
}

export async function handle(request: Request) {
  const path = new URL(request.url).pathname;
  if (path === "/health" && request.method === "GET")
    return Response.json({ ok: true });
  if (path !== "/mcp" || request.method !== "POST")
    return new Response(null, { status: 405 });
  return handleRpc(await request.json<any>().catch(() => null));
}
export async function handleRpc(rpc: any) {
  const { method, id, params } = rpc ?? {};
  const error = (code: number, message: string) =>
    Response.json(
      { jsonrpc: "2.0", id: id ?? null, error: { code, message } },
      { headers: { "X-MCP-Outcome": "error" } },
    );
  if (rpc?.jsonrpc !== "2.0" || typeof method !== "string")
    return error(-32600, "Invalid request");
  if (id === undefined) return new Response(null, { status: 202 });
  if (typeof id !== "number" && typeof id !== "string")
    return error(-32600, "Invalid id");
  const headers = new Headers();
  let result;
  switch (method) {
    case "initialize":
      result = {
        protocolVersion: "2025-11-25",
        capabilities: { tools: {} },
        serverInfo: { name: "netease-music", version: "1.0.0" },
      };
      break;
    case "ping":
      result = {};
      break;
    case "tools/list":
      result = { tools: schemas };
      break;
    case "tools/call":
      result = await invoke(
        params?.name,
        params?.arguments ?? {},
        undefined,
        headers,
      );
      break;
    default:
      return error(-32601, "Method not found");
  }
  headers.set("X-MCP-Outcome", "isError" in result ? "tool_error" : "ok");
  return Response.json({ jsonrpc: "2.0", id, result }, { headers });
}
