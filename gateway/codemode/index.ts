import { accountHint, writeWarning } from "../adapters/failures";
import { failureCode, reasons } from "../../shared/failure";
import { toolPolicy } from "../../shared/mcp";
import {
  jsonBytes,
  searchPageBudget as budget,
} from "../../shared/search-budget";
import { fileId, linkId } from "../../shared/files";
import { keywords } from "../../shared/tool-keywords";
import { MetaError, ToolError, type Call } from "./errors";
import index from "../../catalog/tools.json";
import { catalog, meta, type Entry } from "../../catalog";
import { tools, searchArgs } from "../../shared/tools";
import type { RuntimeEntry, External } from "../mcp/runtime";
import { scope, type Scope } from "../mcp/scope";
import {
  RUN_CODE_CODE_DESCRIPTION,
  RUN_CODE_DESCRIPTION,
  RUN_CODE_VALUE_DESCRIPTION,
  SEARCH_PARAM_DESCRIPTIONS,
  SEARCH_TOOLS_DESCRIPTION,
} from "./prompts";
export { HUB_INSTRUCTIONS } from "./prompts";
const all = scope();
export { hub } from "../../shared/tools";
function overview(access: Scope) {
  return (access.entries ?? catalog)
    .filter((e) => access.map[e.slug])
    .map((e) => ({
      service: e.slug,
      name: e.name,
      summary: e.summary,
      count: access.map[e.slug]?.length ?? 0,
    }));
}
function serviceList(access: Scope) {
  return formatServices(overview(access));
}

export function formatServices(
  entries: { service: string; count: number; summary: string }[],
) {
  if (!entries.length) return "无";
  const labels = entries.map((e) => e.service + "(" + e.count + ")");
  const fixed =
    SEARCH_TOOLS_DESCRIPTION + " 当前可用服务：。" + labels.join("；");
  const parts = entries.map((e) => [...e.summary.replace(/。+$/, "")]);
  const sizes = parts.map((p) => p.length);
  let excess =
    [...fixed].length +
    sizes.reduce((n, size) => n + (size ? size + 1 : 0), 0) -
    240;
  while (excess > 0) {
    const longest = Math.max(...sizes);
    if (!longest) break;
    sizes[sizes.indexOf(longest)] = longest - 1;
    excess -= longest === 1 ? 2 : 1;
  }
  return parts
    .map((part, i) => {
      const size = sizes[i]!;
      const role =
        size === part.length
          ? part.join("")
          : part.slice(0, size - 1).join("") + "…";
      return labels[i] + (size ? " " + role : "");
    })
    .join("；");
}

type SchemaNode = {
  type?: string | string[];
  description?: string;
  const?: unknown;
  enum?: unknown[];
  anyOf?: SchemaNode[];
  properties?: Record<string, SchemaNode>;
  required?: string[];
  items?: SchemaNode;
  additionalProperties?: boolean | SchemaNode;
};
function describeParams(
  schema: (typeof tools)[number]["inputSchema" | "outputSchema"],
  descriptions: Record<string, string>,
) {
  return {
    ...schema,
    properties: Object.fromEntries(
      Object.entries(schema.properties ?? {}).map(([key, p]) => [
        key,
        {
          ...(typeof p === "object" ? p : {}),
          ...(descriptions[key] ? { description: descriptions[key] } : {}),
        },
      ]),
    ),
  };
}
export function hubTools(access: Scope) {
  const services = Object.keys(access.map);
  const summary = serviceList(access);
  const service = services.length ? { enum: services } : { not: {} };
  return {
    tools: tools.map((tool) => {
      if (tool.name === "run_code") {
        const available = index.filter((t) => access.allowed.has(t.id));
        const simple = available.find(
          (t) =>
            !("required" in t.inputSchema && t.inputSchema.required?.length),
        );
        const example = simple ?? available[0];
        const args =
          example?.name === "echo"
            ? '{ message: "ping" }'
            : example?.id === "tomato-novel.search_books"
              ? '{mode:"hot"}'
              : simple
                ? "{}"
                : "args";
        const suffix = example
          ? ` 示例：return await hub.${normalize(example.service)}.${normalize(example.name)}(${args})。`
          : "";
        return {
          ...tool,
          title: "运行代码",
          description: RUN_CODE_DESCRIPTION + suffix,
          inputSchema: describeParams(tool.inputSchema, {
            code: RUN_CODE_CODE_DESCRIPTION,
          }),
          outputSchema: describeParams(tool.outputSchema, {
            value: RUN_CODE_VALUE_DESCRIPTION,
          }),
        };
      }
      const described = describeParams(
        tool.inputSchema,
        SEARCH_PARAM_DESCRIPTIONS,
      );
      return {
        ...tool,
        title: "查找工具",
        description: `${SEARCH_TOOLS_DESCRIPTION} 当前可用服务：${summary}。`,
        inputSchema: {
          ...described,
          properties: {
            ...described.properties,
            service: {
              type: "string",
              ...service,
              description: SEARCH_PARAM_DESCRIPTIONS.service,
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
  if (matches.length !== 1 || matches[0] === undefined)
    throw new MetaError(
      matches.length
        ? "名称有歧义，请指定服务和工具名"
        : "未知服务或工具，请核对名称",
    );
  return matches[0];
}
export function signature(p: SchemaNode, path = "", depth = 8): string {
  if (depth < 0) return "unknown";
  if (p.const !== undefined) return JSON.stringify(p.const);
  if (p.enum) return p.enum.map((v: unknown) => JSON.stringify(v)).join("|");
  if (p.anyOf) {
    const branches = (x: SchemaNode): string[] =>
      x.anyOf ? x.anyOf.flatMap(branches) : [signature(x, path, depth)];
    return [...new Set(branches(p))].join("|");
  }
  if (Array.isArray(p.type)) {
    const types = p.type.map((type: string) =>
      signature({ ...p, type }, path, depth),
    );
    return [...new Set(types)].join("|");
  }
  if (p.type === "array") {
    return "Array<" + signature(p.items ?? {}, path + "[]", depth - 1) + ">";
  }
  if (p.type === "object") {
    if (p.additionalProperties && !Object.keys(p.properties ?? {}).length)
      return `Record<string, ${signature(p.additionalProperties === true ? {} : p.additionalProperties, path + ".*", depth - 1)}>`;
    return (
      "{" +
      Object.entries(p.properties ?? {})
        .map(
          ([k, v]) =>
            k +
            (p.required?.includes(k) ? "" : "?") +
            ":" +
            signature(v, path + "." + k, depth - 1),
        )
        .join(", ") +
      "}"
    );
  }
  return p.type === "integer" ? "number" : (p.type ?? "unknown");
}
const aliases: Record<string, string> = {
  files: "临时储物柜 文件暂存 file storage",
  "tomato-novel": "番茄小说 fanqie novel",
  bilibili: "b站",
  "netease-music": "网易云 cloudmusic wyy",
};
export const searchServices = new Map<
  string,
  { names: string; metadata: string }
>(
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
type DiscoveryTool = (typeof index)[number] | External["tools"][number];

function compactType(schema: SchemaNode) {
  return signature(schema).replace(/"(?:\\.|[^"\\])*"|, /g, (token) =>
    token === ", " ? "," : token,
  );
}

function compactSharedPlan(tools: DiscoveryTool[]) {
  const occurrences = new Map<string, number[]>();
  const nested = new Set<string>();
  function visit(node: unknown) {
    if (!node || typeof node !== "object") return;
    if ("type" in node && node.type === "object" && "properties" in node)
      nested.add(compactType(node as SchemaNode));
    for (const child of Object.values(node)) visit(child);
  }
  const rows = tools.map((tool, i) => {
    const schema: SchemaNode = tool.outputSchema ?? {};
    return Object.entries(schema.properties ?? {}).map(([key, prop]) => {
      visit(prop);
      const field =
        key + (schema.required?.includes(key) ? ":" : "?:") + compactType(prop);
      const ids = occurrences.get(field) ?? [];
      ids.push(i);
      occurrences.set(field, ids);
      return field;
    });
  });
  const groups = new Map<string, string[]>();
  for (const [field, ids] of occurrences) {
    if (ids.length < 2) continue;
    const key = ids.join(",");
    const fields = groups.get(key) ?? [];
    fields.push(field);
    groups.set(key, fields);
  }
  const shapes = [...nested].sort((a, b) => b.length - a.length);
  const object = (fields: string[]) => "{" + fields.join(",") + "}";
  function render(mixins: string[][]) {
    const removed = new Set(mixins.flat());
    const bodies = rows.map((fields) =>
      object(fields.filter((f) => !removed.has(f))),
    );
    const values = [...bodies, ...mixins.map(object)];
    const firstType = values.length;
    // Fold parents first so a child shared only inside one definition stays inline.
    for (const shape of shapes) {
      const count = values.reduce((n, v) => n + v.split(shape).length - 1, 0);
      if (count < 2) continue;
      const name = "T" + (values.length - firstType + 1);
      if (
        count * (jsonBytes(shape) - jsonBytes(name)) <=
        jsonBytes("\nshared " + name + "=" + shape) - 2
      )
        continue;
      for (const [i, value] of values.entries())
        values[i] = value.replaceAll(shape, name);
      values.push(shape);
    }
    const types = [
      ...values.slice(firstType),
      ...values.slice(rows.length, firstType),
    ];
    const outputs = rows.map((fields, i) => {
      const parts = [values[i]];
      mixins.forEach(([field], j) => {
        if (field !== undefined && fields.includes(field))
          parts.push("T" + (values.length - firstType + j + 1));
      });
      return parts.join("&");
    });
    const guide = types
      .map((shape, i) => "\nshared T" + (i + 1) + "=" + shape)
      .join("");
    // All other response bytes are invariant between plans, including string delimiters.
    return { outputs, guide, bytes: jsonBytes([outputs, guide]) };
  }
  const accepted: string[][] = [];
  let best = render(accepted);
  for (const fields of groups.values()) {
    if (
      fields.length === 1 &&
      fields[0] !== undefined &&
      encoder.encode(fields[0].slice(fields[0].indexOf(":") + 1)).length < 32
    )
      continue;
    const trial = render([...accepted, fields]);
    if (best.bytes - trial.bytes >= 24) {
      accepted.push(fields);
      best = trial;
    }
  }
  return best;
}

function serviceGuide(slug: Entry["slug"]) {
  const base = [...(meta[slug].instructions ?? "")];
  const suffix = "…（指令已截断）";
  return base.length <= 500
    ? base.join("")
    : base.slice(0, 500 - suffix.length).join("") + suffix;
}

export function search(
  input: unknown,
  access: Scope = all,
  definitions: readonly DiscoveryTool[] = [
    ...index,
    ...(access.entries ?? []).flatMap((e) =>
      e.kind === "upstream" ? e.tools : [],
    ),
  ],
) {
  const parsed = searchArgs.safeParse(input);
  if (!parsed.success)
    throw new MetaError(
      parsed.error.issues.some((i) => i.path[0] === "cursor")
        ? "cursor 无效，请沿用上页 next_cursor 和筛选条件"
        : "search_tools 参数无效，请核对类型、limit（1–50）和未知字段",
      undefined,
      "INVALID_ARGUMENTS",
    );
  const a = parsed.data;
  const fold = (s: string) => normalize(s.toLowerCase());
  const stem = (term: string) =>
    /^[a-z]{3,}s$/.test(term) && !term.endsWith("ss")
      ? term.slice(0, -1)
      : term;
  const terms = fold(a.query ?? "")
    .split(/\s+/)
    .filter(Boolean)
    .map(stem);
  // A redundant service prefix may accompany a tool query, but cannot match a whole service.
  if (a.service && terms.length > 1 && terms[0] === fold(a.service))
    terms.shift();
  // Only fall back to broad metadata when no tool matches directly.
  type Match = { t: DiscoveryTool; rank: number };
  const direct: Match[] = [],
    related: Match[] = [];
  for (const t of definitions) {
    if (
      !access.allowed.has(t.id) ||
      (a.service && fold(a.service) !== fold(t.service)) ||
      (a.tool && fold(a.tool) !== fold(t.id) && fold(a.tool) !== fold(t.name))
    )
      continue;
    const entry = access.entries?.find((e) => e.slug === t.service);
    const service = searchServices.get(t.service) ?? {
      names: entry?.name ?? "",
      metadata: entry?.summary.toLowerCase() ?? "",
    };
    const haystack = fold(
      [
        ...(a.service ? [] : [t.service, t.id, service.names]),
        t.name,
        t.description,
        t.title,
        keywords[t.id],
      ].join(" "),
    );
    const extra = terms.filter((term) => !haystack.includes(term));
    if (
      extra.length &&
      (a.service || !extra.every((term) => service.metadata.includes(term)))
    )
      continue;
    const name = fold(t.name),
      slug = fold(t.service),
      title = fold(t.title);
    const rank =
      terms.includes(name) ||
      name.split("_").every((part) => terms.includes(stem(part)))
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
  if (offset > total || (total > 0 && offset === total))
    throw new MetaError(
      "cursor 超出范围，请沿用上页 next_cursor 和筛选条件",
      undefined,
      "INVALID_ARGUMENTS",
    );
  const notice = [
    access.notice,
    !found.length && access.allowed.size
      ? `未找到工具，请选择 service 枚举中的服务并省略 query 浏览。 当前可用服务：${serviceList(access)}。`
      : !access.allowed.size && (a.query || a.tool || a.service)
        ? "未找到工具，请核对入口授权。 当前可用服务：无。"
        : "",
  ]
    .filter(Boolean)
    .join(" ");
  const limit = a.limit ?? 20;
  const compact = !a.detail && !a.tool;
  const candidates = found.slice(offset, offset + limit).map(({ t }) => t);
  function renderPage(count: number) {
    const selected = candidates.slice(0, count);
    const service_instructions: Record<string, string> = {};
    const outputs = new Map<string, string>();
    for (const slug of new Set(
      selected.map((t) => t.service as Entry["slug"]),
    )) {
      const tools = selected.filter((t) => t.service === slug);
      const entry = access.entries?.find((e) => e.slug === slug);
      const plan =
        compact && entry?.kind !== "upstream"
          ? compactSharedPlan(tools)
          : undefined;
      service_instructions[slug] =
        (entry?.kind === "upstream"
          ? entry.instructions.slice(0, 500)
          : serviceGuide(slug)) + (plan?.guide ?? "");
      tools.forEach((t, i) =>
        outputs.set(
          t.id,
          plan?.outputs[i] ??
            (t.outputSchema ? compactType(t.outputSchema) : "unknown"),
        ),
      );
    }
    const items = selected.map((t) => ({
      id: t.id,
      signature:
        "hub." +
        normalize(t.service) +
        "." +
        normalize(t.name) +
        "(args: " +
        compactType(t.inputSchema) +
        "): Promise<" +
        outputs.get(t.id) +
        ">",
      title: t.title,
      ...(a.detail ? detailSchema(t) : {}),
    }));
    const next = offset + count;
    return {
      total,
      service_instructions,
      limit,
      cursor: a.cursor ?? null,
      ...(notice ? { notice } : {}),
      items,
      returned: count,
      next_cursor: next < total ? String(next) : null,
    };
  }
  let page = renderPage(candidates.length);
  if (jsonBytes(page) <= budget) return page;
  // Rebuild the guide for the selected prefix so later tools leave no unused types.
  let low = 2,
    high = candidates.length - 1;
  page = renderPage(Math.min(1, candidates.length));
  if (jsonBytes(page) > budget)
    throw new MetaError(
      "发现页超过 24 KiB，请精简工具定义或用 detail=false 浏览。",
      undefined,
      "RESULT_TOO_LARGE",
    );
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const trial = renderPage(mid);
    if (jsonBytes(trial) <= budget) {
      page = trial;
      low = mid + 1;
    } else high = mid - 1;
  }
  return page;
}
function discover(input: unknown, access: Scope) {
  if (input === undefined) return overview(access);
  if (typeof input !== "string") return search(input, access);
  const [service, tool, ...rest] = input.split(".");
  if (!service || tool === "" || rest.length)
    throw new MetaError(
      "请使用 service 或 service.tool",
      undefined,
      "INVALID_ARGUMENTS",
    );
  const page = search({ service, tool, detail: !!tool, limit: 50 }, access);
  if (tool) return page.items[0] ?? null;
  return page;
}
import { ImageExportCollector, type Image, type ToolResponse } from "./images";
import type { StagedImage } from "../../shared/files-port";
const encoder = new TextEncoder();
type ToolResult = {
  content: { type: string; text?: string; data?: string }[];
  structuredContent?: unknown;
  isError?: boolean;
};
export function strip(result: ToolResult, raw = false) {
  const blocks = result.content.filter((b) => b.type !== "image");
  let value = result.structuredContent;
  if (!raw && value === undefined) {
    if (
      blocks.length === 1 &&
      blocks[0]?.type === "text" &&
      typeof blocks[0].text === "string"
    ) {
      value = blocks[0].text;
      try {
        value = JSON.parse(blocks[0].text);
      } catch {
        /* Plain text. */
      }
    } else value = blocks.length ? { content: blocks } : {};
  }
  const json = JSON.stringify(raw ? { ...result, content: blocks } : value);
  if (encoder.encode(json).length <= 131072) return json;

  throw new ToolError(
    "RESULT_TOO_LARGE: 响应超过 128 KiB，请缩小查询范围或分页。",
    "RESULT_TOO_LARGE",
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
type FailureDetail = {
  code?: unknown;
  status?: number;
  retryable?: boolean;
  retry_after_seconds?: number;
  message?: unknown;
};
function failure(
  status: number,
  text: string,
  detail?: FailureDetail,
  hint?: string,
): never {
  if (!detail)
    try {
      const body = JSON.parse(text);
      detail = body?.error?.data ?? body;
    } catch {}
  const raw = detail?.code ?? detail?.status;
  const code = failureCode(
    status === 429 && raw !== "BUSY" ? status : (raw ?? status),
  );
  const retry =
    Number.isSafeInteger(detail?.retry_after_seconds) &&
    Number(detail?.retry_after_seconds) >= 0
      ? detail?.retry_after_seconds
      : undefined;
  const messages = {
    ...reasons,
    INVALID_ARGUMENTS: "请用 search_tools(detail=true) 核对字段和分支条件",
  };
  const message =
    code +
    (code === "RATE_LIMITED" ? " (429)" : "") +
    ": " +
    (hint ?? messages[code]);
  if (
    [
      "BUSY",
      "RATE_LIMITED",
      "MAINTENANCE",
      "TOOL_NOT_ALLOWED",
      "TOOL_UNAVAILABLE",
      "INTERRUPTED",
    ].includes(code) ||
    status >= 500 ||
    status === 429
  )
    throw new MetaError(message, undefined, code, retry);
  throw new ToolError(message, code, retry);
}
export async function run(
  code: string,
  invoke: (
    e: RuntimeEntry,
    tool: string,
    args: object,
    signal: AbortSignal,
    raw?: boolean,
  ) => Promise<Response>,
  access: Scope = all,
  parent?: AbortSignal,
  reload?: (
    id: string,
    signal: AbortSignal,
  ) => Promise<StagedImage | undefined>,
) {
  const calls: Call[] = [];
  const writes = new Set<Call>();
  let readOnly = true;
  const stop = new AbortController();
  const signal = AbortSignal.any([
    AbortSignal.timeout(60000),
    stop.signal,
    ...(parent ? [parent] : []),
  ]);
  try {
    if (typeof code === "string" && encoder.encode(code).length > 32768)
      throw new MetaError(
        "代码超过 32 KiB，请缩短脚本",
        undefined,
        "LIMIT_EXCEEDED",
      );
    if (!access.allowed.size) throw new MetaError("此入口暂无可用工具");
    if (typeof code !== "string") throw new MetaError("代码或配置无效");
    if (signal.aborted) throw new MetaError("调用超时");
    const collector = new ImageExportCollector();
    const { quickjs } = await import("./quickjs");
    const output = await quickjs.run(
      code,
      async (s, t, args, raw) => {
        const e = resolve<RuntimeEntry>(
          [...(access.entries ?? catalog)],
          s,
          (x) => x.slug,
        );
        const target = resolve<DiscoveryTool>(
          e.kind === "upstream"
            ? e.tools
            : index.filter((x) => x.service === e.slug),
          t,
          (x) => x.name,
        );
        if (!access.allowed.has(target.id))
          throw new MetaError(
            "TOOL_NOT_ALLOWED: 请核对入口授权或账号连接",
            undefined,
            "TOOL_NOT_ALLOWED",
          );

        const call: Call = {
          seq: calls.length + 1,
          tool: target.id,
          status: "unconfirmed",
        };
        calls.push(call);
        let response: ToolResponse | undefined;
        try {
          signal.throwIfAborted();
          if (!args || typeof args !== "object" || Array.isArray(args))
            failure(400, "");
          if (!toolPolicy(target.annotations).allowReplay) {
            readOnly = false;
            writes.add(call);
          }
          response = await invoke(e, target.name, args, signal, raw);
          if (response.inlineError?.noWrite) writes.delete(call);
          if (
            response.inlineError?.reason ||
            response.inlineError?.hint ||
            response.inlineError?.noWrite
          )
            failure(
              200,
              "",
              response.inlineError,
              response.inlineError.hint ??
                (e.kind === "upstream"
                  ? undefined
                  : accountHint(e.slug, response.inlineError.reason)),
            );
          if (!response.ok) {
            const text = await response.text();
            if (
              ![400, 401, 403, 404, 413, 422, 429, 503, 504].includes(
                response.status,
              )
            )
              throw new MetaError("工具暂不可用，状态码 " + response.status);
            failure(response.status, text);
          }
          if (response.inline) {
            const { structuredContent, images } = response.inline;
            const data = structuredContent as {
              file?: { file_id?: unknown };
              link?: { link_id?: unknown };
            };
            if (["files.put_file", "files.fetch_file"].includes(call.tool)) {
              const id = fileId.safeParse(data.file?.file_id);
              if (id.success) call.created_file_id = id.data;
            }
            if (
              [
                "files.create_link",
                "files.put_file",
                "files.complete_upload",
              ].includes(call.tool)
            ) {
              const id = linkId.safeParse(data.link?.link_id);
              if (id.success) call.created_link_id = id.data;
            }
            call.status = "succeeded";
            const content = raw
              ? [{ type: "text", text: JSON.stringify(structuredContent) }]
              : [];
            for (const image of images) collector.add(image);
            // HTTP waits on child responses until the run finishes. Release evicted bytes.
            delete response.inline;
            return strip({ structuredContent, content }, raw);
          }
          const msg = await response
            .json<{
              result?: ToolResult & { structuredContent?: FailureDetail };
              error?: FailureDetail & { data?: FailureDetail };
            }>()
            .catch(() => {
              throw new MetaError(
                "工具响应无效，请核对目标状态",
                undefined,
                "INVALID_RESPONSE",
              );
            });
          if (msg.result?.isError || msg.error) {
            const blocks = msg.result?.content;
            const text = Array.isArray(blocks)
              ? blocks
                  .filter((b) => b?.type === "text")
                  .map((b) => b.text)
                  .join(" ")
              : "";
            failure(
              200,
              text,
              msg.error?.data ?? msg.error ?? msg.result?.structuredContent,
            );
          }
          if (!Array.isArray(msg.result?.content))
            throw new MetaError(
              "工具响应无效，请核对目标状态",
              undefined,
              "INVALID_RESPONSE",
            );
          call.status = "succeeded";
          return strip(msg.result, raw);
        } catch (err) {
          const known =
            err instanceof MetaError || err instanceof ToolError
              ? err
              : undefined;
          if (writes.has(call)) {
            call.code =
              known?.code ?? (signal.aborted ? "TIMEOUT" : "TOOL_UNAVAILABLE");
            call.status = "unconfirmed";
            throw new MetaError(
              known?.message ?? "写入响应异常",
              undefined,
              call.code,
            );
          }
          if (!signal.aborted && call.status !== "succeeded") {
            call.status = "failed";
            call.code = known?.code ?? "TOOL_UNAVAILABLE";
          }
          throw err;
        }
      },
      signal,
      access.map,
      (input) => discover(input, access),
    );
    const failed_calls = calls
      .filter((c) => c.status === "failed")
      .map(({ seq, tool, code }) => ({ seq, tool, code }));
    const result = failed_calls.length ? { ...output, failed_calls } : output;
    const images = await collector.export(
      output.value,
      reload ? (id) => reload(id, signal) : undefined,
    );
    if (encoder.encode(JSON.stringify(result)).length > 32768)
      throw new MetaError(
        "输出超过 32 KiB，请减少返回字段或日志",
        undefined,
        "RESULT_TOO_LARGE",
      );
    return success(result, images);
  } catch (err) {
    const known =
      err instanceof MetaError || err instanceof ToolError ? err : undefined;
    const error = signal.aborted
      ? "调用超时"
      : (known?.message ?? "脚本执行失败，请核对调用记录与返回值");
    const receipt = {
      started: calls.length,
      succeeded: 0,
      failed: 0,
      unconfirmed: 0,
      // In-flight children may still settle after the sandbox stops.
      calls: calls.map((call) => ({ ...call })),
    };
    for (const call of receipt.calls) {
      receipt[call.status]++;
      if (call.status === "unconfirmed")
        call.code ??= signal.aborted ? "TIMEOUT" : "INTERRUPTED";
    }
    const replaySafe = readOnly;
    const checks = new Set(
      Array.from(writes, (c) => writeWarning(c.tool, c.status === "succeeded")),
    );
    throw new MetaError(
      [error, ...checks].join(" "),
      receipt,
      signal.aborted ? "TIMEOUT" : (known?.code ?? "TOOL_UNAVAILABLE"),
      signal.aborted || !replaySafe ? undefined : known?.retry_after_seconds,
      replaySafe,
    );
  } finally {
    stop.abort();
  }
}
