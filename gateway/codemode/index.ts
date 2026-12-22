import { MetaError, ToolError, type Call } from "./errors";
import index from "../../catalog/tools.json";
import { catalog, type Entry } from "../../catalog";
import {
  feedbackServiceDescription,
  feedbackServices,
  feedbackTool,
  tools,
  searchArgs,
} from "../../shared/tools";
import type { Env } from "../env";
import { scope, type Scope } from "../mcp/scope";
const all = scope();
export { hub } from "../../shared/tools";
function overview(access: Scope) {
  return catalog
    .filter((e) => access.map[e.slug])
    .map((e) => ({
      service: e.slug,
      name: e.name,
      count: access.map[e.slug].length,
    }));
}
export function hubTools(access: Scope) {
  const services = Object.keys(access.map);
  const summary = overview(access)
    .map((e) => `${e.service} (${e.name}, ${e.count})`)
    .join(", ");
  const service = services.length ? { enum: services } : { not: {} };
  return {
    tools: tools.map((tool) => {
      if (tool.name === "run_code") {
        const available = index.filter((t) =>
          access.allowed.has(t.service + "." + t.name),
        );
        const simple = available.filter(
          (t) =>
            !("required" in t.inputSchema && t.inputSchema.required?.length),
        );
        const concise = simple.find((t) => t.name === "bili_hot_search");
        const example = concise ?? simple[0] ?? available[0];
        if (!example) return tool;
        const args = simple.length ? "{}" : "args";
        const call = `await hub.${normalize(example.service)}.${normalize(example.name)}(${args})`;
        return {
          ...tool,
          description:
            tool.description +
            ` Example: return ${concise ? `(${call}).items.slice(0, 3)` : call}`,
        };
      }
      const search = tool.name === "search_tools";
      return {
        ...tool,
        description: search
          ? tool.description + ` Available services: ${summary || "none"}.`
          : tool.description,
        inputSchema: {
          ...tool.inputSchema,
          properties: {
            ...tool.inputSchema.properties,
            service: {
              type: "string",
              ...(search ? service : { enum: feedbackServices(services) }),
              description: search
                ? searchArgs.shape.service.description
                : feedbackServiceDescription,
            },
          },
        },
      };
    }),
  };
}
const normalize = (s: string) => s.replaceAll("-", "_");
function resolve<T>(items: T[], name: string, key: (item: T) => string) {
  const matches = items.filter((x) => normalize(key(x)) === normalize(name));
  if (matches.length !== 1)
    throw new MetaError(
      matches.length ? "Ambiguous name" : "Unknown service or tool",
    );
  return matches[0];
}
function signature(p: any, depth = 4): string {
  if (depth < 0) return "unknown";
  if (p.const !== undefined) return JSON.stringify(p.const);
  if (p.enum) return p.enum.map((v: unknown) => JSON.stringify(v)).join("|");
  if (p.anyOf) {
    const branches = (x: any): string[] =>
      x.anyOf ? x.anyOf.flatMap(branches) : [signature(x, depth)];
    return [...new Set(branches(p))].join("|");
  }
  if (Array.isArray(p.type)) {
    const types = p.type.map((type: string) =>
      signature({ ...p, type }, depth),
    );
    return [...new Set(types)].join("|");
  }
  if (p.type === "array")
    return "Array<" + signature(p.items ?? {}, depth - 1) + ">";
  if (p.type === "object")
    return (
      "{" +
      Object.entries(p.properties ?? {})
        .map(
          ([k, v]) =>
            k +
            (p.required?.includes(k) ? "" : "?") +
            ":" +
            signature(v, depth - 1),
        )
        .join(", ") +
      "}"
    );
  return p.type === "integer" ? "number" : (p.type ?? "unknown");
}
const aliases: Record<string, string> = {
  "tomato-novel": "番茄小说",
  bilibili: "b站",
};
const services = new Map<string, { names: string; metadata: string }>(
  catalog.map((e) => [
    e.slug,
    {
      names: [e.name, aliases[e.slug]].join(" "),
      metadata: [...e.tags, e.summary].join(" ").toLowerCase(),
    },
  ]),
);
function detailSchema(t: object) {
  return JSON.parse(
    JSON.stringify(t, (key, value) => {
      if (
        key === "$schema" ||
        (key === "minimum" && value === Number.MIN_SAFE_INTEGER) ||
        (key === "maximum" && value === Number.MAX_SAFE_INTEGER)
      )
        return undefined;
      return value;
    }),
  );
}
export function search(input: unknown, access: Scope = all) {
  const parsed = searchArgs.safeParse(input);
  if (!parsed.success)
    throw new MetaError(
      parsed.error.issues.some((i) => i.path[0] === "cursor")
        ? "Invalid cursor: use nextCursor from the previous page"
        : "Invalid search_tools arguments: check types, limit (1–50) and unknown fields",
    );
  const a = parsed.data;
  const fold = (s: string) => normalize(s.toLowerCase());
  const terms = fold(a.query ?? "")
    .split(/\s+/)
    .filter(Boolean);
  // Only fall back to broad metadata when no tool matches directly.
  type Match = { t: (typeof index)[number]; rank: number };
  const direct: Match[] = [],
    related: Match[] = [];
  for (const t of index) {
    if (
      !access.allowed.has(t.service + "." + t.name) ||
      (a.service && fold(a.service) !== fold(t.service)) ||
      (a.tool && fold(a.tool) !== fold(t.name))
    )
      continue;
    const service = services.get(t.service)!;
    const haystack = fold(
      [t.service, service.names, t.name, t.description, t.title].join(" "),
    );
    const extra = terms.filter((term) => !haystack.includes(term));
    if (!extra.every((term) => service.metadata.includes(term))) continue;
    const name = fold(t.name),
      slug = fold(t.service),
      title = fold(t.title);
    const rank = terms.includes(name)
      ? 3
      : terms.includes(slug)
        ? 2
        : terms.some((term) => name.includes(term) || title.includes(term))
          ? 1
          : 0;
    (extra.length ? related : direct).push({ t, rank });
  }
  const found = (direct.length ? direct : related).sort(
    (a, b) => b.rank - a.rank,
  );
  const total = found.length,
    offset = Number(a.cursor ?? 0);
  if (offset > total)
    throw new MetaError("Invalid cursor: offset exceeds total");
  const notice =
    access.notice ||
    (!found.length
      ? "No matches. Choose a service from the service enum and omit query to browse its tools."
      : "");
  const page = [];
  const header = { total, ...(notice ? { notice } : {}) };
  // Reserve the largest possible cursor before adding whole entries.
  let remaining =
    (a.detail ? 24576 : 12288) -
    encoder.encode(
      JSON.stringify({ ...header, nextCursor: String(total), tools: [] }),
    ).length;
  for (const {
    t: { annotations: _, ...t },
  } of found.slice(offset, offset + (a.limit ?? 20))) {
    const item = {
      signature:
        "hub." +
        normalize(t.service) +
        "." +
        normalize(t.name) +
        "(args: " +
        signature(t.inputSchema) +
        "): Promise<" +
        signature(t.outputSchema ?? {}, 3) +
        ">",
      title: t.title,
      ...(a.detail ? detailSchema(t) : {}),
    };
    remaining -=
      encoder.encode(JSON.stringify(item)).length + (page.length ? 1 : 0);
    if (remaining < 0 && page.length) break;
    page.push(item);
  }
  const next = offset + page.length;
  return {
    ...header,
    tools: page,
    ...(next < total ? { nextCursor: String(next) } : {}),
  };
}
function discover(input: unknown, access: Scope) {
  if (input === undefined) return overview(access);
  if (typeof input !== "string") return search(input, access);
  const [service, tool, ...rest] = input.split(".");
  if (!service || tool === "" || rest.length)
    throw new MetaError("Use service or service.tool");
  const page = search({ service, tool, detail: !!tool, limit: 50 }, access);
  if (tool) return page.tools[0] ?? null;
  if (page.nextCursor)
    throw new MetaError("Use hub.api({service, cursor}) to page through tools");
  return page.tools;
}
type Image = { type: "image"; mimeType: string; data: string };
const encoder = new TextEncoder();
export function strip(result: any, images: Image[], raw = false) {
  const start = images.length;
  const content = result.content.map((b: any) => {
    if (b.type !== "image") return b;
    const index = images.length < 4 ? images.push(b) - 1 : null;
    return { kind: "image", mimeType: b.mimeType, index };
  });
  const attachments = content.filter((b: any) => b.kind === "image");
  const blocks = content.filter((b: any) => b.kind !== "image");
  let value = result.structuredContent;
  if (!raw && value === undefined) {
    if (blocks.length === 1 && blocks[0].type === "text") {
      value = blocks[0].text;
      try {
        value = JSON.parse(value);
      } catch {
        /* Plain text. */
      }
    } else value = blocks.length ? { content: blocks } : {};
  }
  const json = JSON.stringify(
    raw
      ? { ...result, content }
      : attachments.length
        ? {
            ...(value && typeof value === "object" && !Array.isArray(value)
              ? value
              : { value }),
            images: attachments,
          }
        : value,
  );
  if (encoder.encode(json).length <= 65536) return json;
  images.length = start;
  throw new ToolError(
    "RESULT_TOO_LARGE: response exceeds 64 KiB; narrow the query or paginate.",
  );
}
export function success(
  structuredContent: Record<string, unknown>,
  images: Image[] = [],
) {
  return {
    structuredContent,
    content: [
      { type: "text", text: JSON.stringify(structuredContent) },
      ...images,
    ],
  };
}
// Summarize by allowlisted categories, never forward arbitrary upstream text.
function failure(
  status: number,
  text: string,
  schema?: { properties?: object },
): never {
  if (/budget|quota|额度|流量已用完|预算/i.test(text))
    throw new MetaError("BUDGET_EXHAUSTED: check quota before retrying");
  if (/busy|繁忙|占用|正在使用中/i.test(text))
    throw new MetaError("BUSY: retry later");
  if (status === 429 || /\b429\b|rate.?limit|限流|频繁/i.test(text))
    throw new MetaError("RATE_LIMITED (429): retry later");
  if (status === 503 || /maintenance|维护|媒体服务暂不可用/i.test(text))
    throw new MetaError("MAINTENANCE: service unavailable");
  if ([401, 403].includes(status))
    throw new MetaError("TOOL_NOT_ALLOWED: Tool not allowed in this endpoint");
  if (status >= 500) throw new MetaError("Tool unavailable");
  if (status === 404 || /not found|不存在|未找到|找不到/i.test(text))
    throw new ToolError("NOT_FOUND: item not found; check the identifier.");
  if (status === 413 || /too (many|large|long)|超限|上限|exceed/i.test(text))
    throw new ToolError("LIMIT_EXCEEDED: request fewer items or paginate.");
  if (
    [400, 422, -32602].includes(status) ||
    /invalid|missing|required|参数|必填|格式|请输入/i.test(text)
  ) {
    const field = Object.keys(schema?.properties ?? {}).find((key) =>
      text.split(/[^a-zA-Z0-9_]+/).includes(key),
    );
    throw new ToolError(
      `INVALID_ARGUMENTS: check ${field ?? "required fields and types"} with search_tools detail=true.`,
    );
  }
  throw new ToolError("REQUEST_FAILED: check the input or try another item.");
}
export async function run(
  env: Env,
  ipHash: string,
  code: string,
  invoke: (
    e: Entry,
    tool: string,
    args: object,
    signal: AbortSignal,
  ) => Promise<Response>,
  access: Scope = all,
  parent?: AbortSignal,
) {
  const calls: Call[] = [];
  const stop = new AbortController();
  const signal = AbortSignal.any([
    AbortSignal.timeout(25000),
    stop.signal,
    ...(parent ? [parent] : []),
  ]);
  try {
    if (typeof code === "string" && encoder.encode(code).length > 8192)
      throw new MetaError("Code exceeds 8 KiB");
    if (!access.allowed.size)
      throw new MetaError("No tools available in this endpoint");
    if (!ipHash || typeof code !== "string")
      throw new MetaError("Invalid code or configuration");
    if (signal.aborted) throw new MetaError("Timeout");
    const permit = await env.LEDGER.get(env.LEDGER.idFromName("global")).fetch(
      "https://internal/code",
      { method: "POST", body: ipHash, signal },
    );
    if (signal.aborted) throw new MetaError("Timeout");
    if (!permit.ok || (await permit.json()) !== true)
      throw new MetaError("BUDGET_EXHAUSTED: code budget unavailable");
    const images: Image[] = [];
    let selected: number[] | undefined;
    const { quickjs } = await import("./quickjs");
    const output = await quickjs.run(
      code,
      async (s, t, args, raw) => {
        if (normalize(t) === feedbackTool.name)
          throw new MetaError("submit_feedback forbidden");
        const e = resolve(catalog, s, (x) => x.slug);
        const target = resolve(
          index.filter((x) => x.service === e.slug),
          t,
          (x) => x.name,
        );
        if (!access.allowed.has(e.slug + "." + target.name))
          throw new MetaError(
            "TOOL_NOT_ALLOWED: Tool not allowed in this endpoint",
          );
        if (!args || typeof args !== "object" || Array.isArray(args))
          failure(400, "");
        const call: Call = {
          tool: e.slug + "." + target.name,
          status: "unconfirmed",
        };
        calls.push(call);
        let response: Response | undefined;
        try {
          response = await invoke(e, target.name, args, signal);
          if (!response.ok) {
            const text = await response.text();
            if (
              ![400, 401, 403, 404, 413, 422, 429, 503].includes(
                response.status,
              )
            )
              throw new MetaError("Tool unavailable: " + response.status);
            failure(response.status, text, target.inputSchema);
          }
          const msg = await response.json<any>();
          if (msg.result?.isError || msg.error)
            failure(
              msg.error?.code,
              JSON.stringify(msg.error ?? msg.result),
              target.inputSchema,
            );
          if (!Array.isArray(msg.result?.content))
            throw new MetaError("Invalid tool response");
          const result = strip(msg.result, images, raw);
          if (!signal.aborted) call.status = "succeeded";
          return result;
        } catch (err) {
          if (!signal.aborted) {
            call.status = "failed";
            call.code =
              err instanceof MetaError || err instanceof ToolError
                ? (/^(BUDGET_EXHAUSTED|BUSY|RATE_LIMITED|MAINTENANCE|TOOL_NOT_ALLOWED|NOT_FOUND|LIMIT_EXCEEDED|INVALID_ARGUMENTS|REQUEST_FAILED|RESULT_TOO_LARGE)(?=[: ])/.exec(
                    err.message,
                  )?.[0] ?? "TOOL_UNAVAILABLE")
                : "TOOL_UNAVAILABLE";
            const retry = response?.headers.get("Retry-After");
            if (
              retry &&
              /^\d+$/.test(retry) &&
              Number.isSafeInteger(Number(retry))
            )
              call.retryAfter = Number(retry);
          }
          throw err;
        }
      },
      signal,
      access.map,
      (input, keep) => {
        if (!keep) return discover(input, access);
        if (
          !Array.isArray(input) ||
          input.some((i) => !Number.isInteger(i) || i < 0 || i >= images.length)
        )
          throw new MetaError(
            "hub.images.keep expects an array of non-negative integer indices within the collected images",
          );
        selected = [...new Set<number>(input)];
        return null;
      },
    );
    return success(output, selected?.map((i) => images[i]) ?? images);
  } catch (err) {
    const error = signal.aborted
      ? "Timeout"
      : err instanceof MetaError
        ? err.message
        : "Execution failed";
    const receipt = {
      started: calls.length,
      succeeded: 0,
      failed: 0,
      unconfirmed: 0,
      calls,
    };
    for (const call of calls) {
      receipt[call.status]++;
      if (call.status === "unconfirmed")
        call.code = signal.aborted ? "TIMEOUT" : "INTERRUPTED";
    }
    throw new MetaError(error, receipt);
  } finally {
    stop.abort();
  }
}
