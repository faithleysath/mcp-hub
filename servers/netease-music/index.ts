import { client, Failure } from "./client.ts";
import { manifest } from "./manifest";
import { createExecutor, ToolFault } from "../../shared/mcp";

type Store = Pick<Cache, "match" | "put">;
const content = (value: unknown) => [
  { type: "text" as const, text: JSON.stringify(value) },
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
  return data;
}

function fail(e: unknown) {
  if (e instanceof Error && "retry" in e) throw e;
  return {
    isError: true as const,
    content: content({
      error: e instanceof ToolFault ? e.message : "网易云响应格式无效",
    }),
  };
}
function execute(
  name: string,
  args: unknown,
  cache: Store | undefined,
  signal: AbortSignal,
  headers?: Headers,
  beforeOrigin?: () => Promise<void>,
) {
  return createExecutor<ReturnType<typeof client>>(manifest.tools, {
    invalid: "参数无效，请检查十进制字符串 ID、类型和分页范围",
    fail,
    async aroundRun(tool, input, run) {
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
      const data = cached?.success ? cached.data : await run();
      const result = fit(data, "offset" in input ? Number(input.offset) : 0);
      if (cache && !cached?.success && !signal.aborted)
        await cache
          .put(
            key,
            Response.json(data, {
              headers: { "Cache-Control": "public, max-age=" + tool.meta!.ttl },
            }),
          )
          .catch(() => {});
      if (cache) headers?.set("X-MCP-Cache", cached?.success ? "hit" : "miss");
      return result;
    },
  })(name, args, client(signal));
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
    return fail(e);
  } finally {
    clearTimeout(timer!);
  }
}
