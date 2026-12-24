import { toolFailure } from "../../shared/failure";
import { client, Failure } from "./client";
import { manifest } from "./manifest";
import { createExecutor, ToolFault } from "../../shared/mcp";
import { createHash } from "node:crypto";
import { Buffer } from "node:buffer";
import { clip } from "./normalize";
import type { Row } from "./public";
type Store = Pick<Cache, "match" | "put">;
const content = (data: unknown) => [
  { type: "text" as const, text: JSON.stringify(data) },
];
function size(data: Row) {
  return Buffer.byteLength(
    JSON.stringify({ structuredContent: data, content: content(data) }),
  );
}
export function fit(data: Row, offset: number) {
  // 游标只对整页生效；先缩短正文，不丢页内记录。
  while (size(data) > 48 * 1024 - 256) {
    data.truncated = true;
    const k = Array.isArray(data.items) ? "items" : undefined;
    const keys =
      "translation_lines" in data
        ? ["items", "translation_lines", "romanization_lines"]
        : k
          ? [k]
          : [];
    const n = Math.max(0, ...keys.map((k) => data[k]?.length ?? 0));
    if (n > 1 && !data.next_cursor && "next_offset" in data) {
      const count = Math.floor(n / 2);
      for (const key of keys) data[key]?.splice(count);
      data.returned = count;
      data.next_offset = offset + count;
      continue;
    }
    if (k && "missing_ids" in data && n > 1) {
      const removed = data.items.splice(Math.floor(n / 2));
      data.returned = data.items.length;
      data.omitted_ids = [
        ...removed.map((s: Row) => s.id),
        ...(data.omitted_ids ?? []),
      ];
      continue;
    }
    const strings: { row: Row; key: string }[] = [];
    function collect(row: Row) {
      for (const [key, v] of Object.entries(row)) {
        if (
          key === "freshness" ||
          key === "cursor" ||
          key === "next_cursor" ||
          key === "url" ||
          key.endsWith("id")
        )
          continue;
        if (typeof v === "string" && v.length > 24) strings.push({ row, key });
        else if (v && typeof v === "object") collect(v);
      }
    }
    collect(data);
    if (!strings.length) {
      if (k && data[k].length) {
        if (k && "missing_ids" in data)
          data.omitted_ids = [
            ...data.items.map((s: Row) => s.id),
            ...(data.omitted_ids ?? []),
          ];
        data[k] = [];
        data.returned = 0;
        data.notice =
          "Result too large; reduce the page size or split the request";
        continue;
      }
      throw new Failure("Item too large; request smaller batches", "TOO_LARGE");
    }
    for (const { row, key } of strings)
      row[key] = clip(row[key], Math.floor(row[key].length / 3)) + "…";
  }
  return data;
}
export function valid(data: Row) {
  if (
    !data ||
    data.name?.startsWith?.("Разные артисты") ||
    data.error ||
    data.partial ||
    data.missing_ids?.length ||
    data.truncated ||
    (data.status && data.status !== "ok")
  )
    return false;
  const rows = data.items;
  if (rows != null)
    return (
      Array.isArray(rows) &&
      rows.length > 0 &&
      rows.every(
        (x) =>
          x && Object.keys(x).length && !x.name?.startsWith?.("Разные артисты"),
      )
    );
  return Object.entries(data).some(
    ([k, v]) =>
      k !== "freshness" &&
      v != null &&
      v !== "" &&
      (!Array.isArray(v) || v.length),
  );
}
function fail(e: unknown) {
  if (e instanceof Error && "retry" in e) throw e;
  return {
    isError: true as const,
    content: content(
      toolFailure(
        e instanceof Failure
          ? e.code
          : e instanceof ToolFault
            ? "INVALID_ARGUMENTS"
            : "INVALID_RESPONSE",
        e instanceof ToolFault
          ? e.message
          : "Invalid NetEase response; retry later",
        e instanceof Failure &&
          ["TIMEOUT", "UPSTREAM", 429, 500, 502, 503, 504].includes(e.code),
      ),
    ),
  };
}
export async function invoke(
  name: string,
  args: unknown,
  cache?: Store,
  headers?: Headers,
  ctx?: ExecutionContext,
  parent?: AbortSignal,
) {
  const controller = new AbortController();
  const signal = parent
    ? AbortSignal.any([controller.signal, parent])
    : controller.signal;
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(
        new Failure("Tool timeout after 10 seconds; retry later", "TIMEOUT"),
      );
      controller.abort();
    }, 10000);
  });
  const execute = createExecutor<ReturnType<typeof client>>(manifest.tools, {
    invalid: "Invalid arguments; check IDs, types and pagination",
    fail,
    async aroundRun(tool, input, run) {
      const canonical = JSON.stringify(input, Object.keys(input).sort());
      const key =
        "https://mcp.isok.dev/_cache/netease/v5/" +
        name +
        "/" +
        createHash("sha256").update(Buffer.from(canonical)).digest("hex");
      const hit = await cache?.match(key).catch(() => undefined);
      const parsed =
        hit && tool.output.safeParse(await hit.json().catch(() => null));
      const ttl = tool.meta!.ttl!;
      if (parsed?.success && valid(parsed.data)) {
        const f = parsed.data.freshness as Row;
        const age = Math.floor((Date.now() - Date.parse(f.fetched_at)) / 1000);
        if (age >= 0 && age < ttl && f.ttl_sec === ttl) {
          headers?.set("X-MCP-Cache", "hit");
          return fit(
            { ...parsed.data, freshness: { ...f, cached: true, age_sec: age } },
            input.offset ?? 0,
          );
        }
      }
      signal.throwIfAborted();
      signal.throwIfAborted();
      signal.throwIfAborted();
      headers?.set("X-MCP-Cache", "miss");
      const value = fit(await run(), input.offset ?? 0);
      if (cache && valid(value) && !signal.aborted) {
        const put = cache
          .put(
            key,
            Response.json(value, {
              headers: { "Cache-Control": "public, max-age=" + ttl },
            }),
          )
          .catch(() => {});
        if (ctx) ctx.waitUntil(put);
        else await put;
      }
      return value;
    },
  });
  try {
    return await Promise.race([execute(name, args, client(signal)), timeout]);
  } catch (e) {
    return fail(e);
  } finally {
    clearTimeout(timer!);
    controller.abort();
  }
}
