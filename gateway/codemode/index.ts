import { fileId, linkId } from "../../shared/files";
import { keywords } from "../../shared/tool-keywords";
import {
  appAccountAuthMessage,
  failureCode,
  writeWarning,
} from "../../shared/failure";
import { MetaError, ToolError, type Call } from "./errors";
import index from "../../catalog/tools.json";
import { catalog, meta, type Entry } from "../../catalog";
import { tools, searchArgs } from "../../shared/tools";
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
const roles: Record<Entry["slug"], string> = {
  "tomato-novel": "搜索和阅读番茄小说，管理书库",
  bilibili: "占位服务，仅提供 echo 连通性测试",
  "netease-music": "占位服务，仅提供 echo 连通性测试",
  files: "暂存文件，分享下载短链",
  ai: "占位服务，仅提供 echo 连通性测试",
};
function overview(access: Scope) {
  return catalog
    .filter((e) => access.map[e.slug])
    .map((e) => ({
      service: e.slug,
      name: e.name,
      summary: roles[e.slug],
      count: access.map[e.slug].length,
    }));
}
function serviceList(access: Scope) {
  const entries = overview(access);
  if (!entries.length) return "无";
  const labels = entries.map((e) => e.service + "(" + e.count + ")");
  const fixed =
    SEARCH_TOOLS_DESCRIPTION + " 当前可用服务：。" + labels.join("；");
  const budget = Math.max(
    0,
    Math.floor((240 - [...fixed].length) / entries.length) - 1,
  );
  return entries
    .map(({ summary }, i) => {
      const chars = [...summary];
      const role =
        chars.length > budget
          ? chars.slice(0, budget - 1).join("") + "…"
          : summary;
      return labels[i] + (budget ? " " + role : "");
    })
    .join("；");
}

function describeParams(schema: any, descriptions: Record<string, string>) {
  return {
    ...schema,
    properties: Object.fromEntries(
      Object.entries(schema.properties ?? {}).map(([key, p]: [string, any]) => [
        key,
        { ...p, description: descriptions[key] ?? p?.description },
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
  if (matches.length !== 1)
    throw new MetaError(
      matches.length ? "Ambiguous name" : "Unknown service or tool",
    );
  return matches[0];
}
export function signature(p: any, path = "", depth = 8): string {
  if (depth < 0) return "unknown";
  if (p.const !== undefined) return JSON.stringify(p.const);
  if (p.enum) return p.enum.map((v: unknown) => JSON.stringify(v)).join("|");
  if (p.anyOf) {
    const branches = (x: any): string[] =>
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
      return `Record<string, ${signature(p.additionalProperties, path + ".*", depth - 1)}>`;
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
type SharedPlan = {
  definitions: Map<string, string>;
  topMixins: Map<string, { name: string; fields: Set<string> }>;
};

function compactText(text: string): string {
  return text.replaceAll(", ", ",").replaceAll(": ", ":");
}

function compactSharedPlan(service: string): SharedPlan {
  const tools = index.filter((x) => x.service === service);
  const counts = new Map<string, { text: string; count: number }>();
  const visit = (node: any) => {
    if (!node || typeof node !== "object") return;
    if (node.type === "object" && Object.keys(node.properties ?? {}).length) {
      const text = compactText(signature(node));
      const key = JSON.stringify(detailSchema(node));
      const entry = counts.get(key) ?? { text, count: 0 };
      entry.count++;
      counts.set(key, entry);
    }
    for (const value of Object.values(node)) visit(value);
  };
  for (const tool of tools) visit(tool.outputSchema);
  const definitions = new Map<string, string>();
  let next = 1;
  for (const entry of counts.values())
    if (entry.count >= 2 && entry.text.length >= 24)
      definitions.set(entry.text, `T${next++}`);

  const fieldGroups = new Map<
    string,
    { fields: Map<string, string>; tools: string[] }
  >();
  for (const tool of tools) {
    const schema = tool.outputSchema as any;
    const required = new Set<string>(schema.required ?? []);
    const fields = Object.entries(schema.properties ?? {}).map(
      ([name, prop]) => {
        const type = compactText(
          [...definitions.entries()]
            .sort((a, b) => b[0].length - a[0].length)
            .reduce(
              (text, [shape, alias]) => text.replaceAll(shape, alias),
              signature(prop),
            ),
        );
        return {
          name,
          text: `${name}${required.has(name) ? "" : "?"}:${type}`,
          key: `${name}|${required.has(name) ? "required" : "optional"}|${type}`,
        };
      },
    );
    for (const field of fields) {
      const matchingTools = tools
        .filter((other) => {
          const otherSchema = other.outputSchema as any;
          const otherRequired = new Set<string>(otherSchema.required ?? []);
          const otherProp = otherSchema.properties?.[field.name];
          if (!otherProp) return false;
          const otherType = compactText(
            [...definitions.entries()]
              .sort((a, b) => b[0].length - a[0].length)
              .reduce(
                (text, [shape, alias]) => text.replaceAll(shape, alias),
                signature(otherProp),
              ),
          );
          return (
            `${field.name}${otherRequired.has(field.name) ? "" : "?"}:${otherType}` ===
            field.text
          );
        })
        .map((other) => other.id)
        .sort();
      if (matchingTools.length < 2) continue;
      const groupKey = matchingTools.join("\u0000");
      const group = fieldGroups.get(groupKey) ?? {
        fields: new Map<string, string>(),
        tools: matchingTools,
      };
      group.fields.set(field.name, field.text);
      fieldGroups.set(groupKey, group);
    }
  }

  const topMixins = new Map<string, { name: string; fields: Set<string> }>();
  for (const group of fieldGroups.values()) {
    const fields = [...group.fields.entries()].sort(([a], [b]) =>
      a.localeCompare(b),
    );
    const shape = `{${fields.map(([, text]) => text).join(",")}}`;
    const name = `T${next++}`;
    const removedLength = fields.reduce(
      (sum, [, text]) => sum + text.length + 1,
      0,
    );
    const addedLength = shape.length + group.tools.length * (name.length + 1);
    const netSavings = removedLength * group.tools.length - addedLength;
    if (netSavings <= 0 || (fields.length === 1 && group.tools.length < 4))
      continue;
    definitions.set(shape, name);
    for (const toolId of group.tools)
      topMixins.set(`${toolId}:${name}`, {
        name,
        fields: new Set(fields.map(([field]) => field)),
      });
  }
  return { definitions, topMixins };
}

function compactSignature(
  schema: any,
  shared: Map<string, string>,
  mixins: { name: string; fields: Set<string> }[] = [],
): string {
  if (
    schema?.type === "object" &&
    Object.keys(schema.properties ?? {}).length
  ) {
    const required = new Set<string>(schema.required ?? []);
    const fields = Object.entries(schema.properties)
      .filter(([name]) => !mixins.some((m) => m.fields.has(name)))
      .map(
        ([name, prop]) =>
          `${name}${required.has(name) ? "" : "?"}:${compactSignature(prop, shared)}`,
      );
    const base = `{${fields.join(",")}}`;
    const compacted = [...shared.entries()]
      .sort((a, b) => b[0].length - a[0].length)
      .reduce((text, [shape, name]) => text.replaceAll(shape, name), base);
    return compacted + mixins.map((m) => `&${m.name}`).join("");
  }
  const raw = signature(schema);
  if (!shared.size) return compactText(raw);
  return compactText(
    [...shared.entries()]
      .sort((a, b) => b[0].length - a[0].length)
      .reduce((text, [shape, name]) => text.replaceAll(shape, name), raw),
  );
}

function serviceGuide(slug: string, shared: Map<string, string>): string {
  const base = [...(meta[slug as keyof typeof meta].instructions ?? "")];
  const suffix = "…（指令已截断）";
  const instruction =
    base.length <= 500
      ? base.join("")
      : base.slice(0, 500 - suffix.length).join("") + suffix;
  const definitions = [...shared.entries()]
    .map(([shape, name]) => `shared ${name}=${compactText(shape)}`)
    .join("");
  return instruction + definitions;
}

export function search(input: unknown, access: Scope = all) {
  const parsed = searchArgs.safeParse(input);
  if (!parsed.success)
    throw new MetaError(
      parsed.error.issues.some((i) => i.path[0] === "cursor")
        ? "Invalid cursor: use next_cursor from the previous page"
        : "Invalid search_tools arguments: check types, limit (1–50) and unknown fields",
      undefined,
      "INVALID_ARGUMENTS",
    );
  const a = parsed.data;
  const fold = (s: string) => normalize(s.toLowerCase());
  const terms = fold(a.query ?? "")
    .split(/\s+/)
    .filter(Boolean)
    .map((term) =>
      /^[a-z]{3,}s$/.test(term) && !term.endsWith("ss")
        ? term.slice(0, -1)
        : term,
    );
  // A redundant service prefix may accompany a tool query, but cannot match a whole service.
  if (a.service && terms.length > 1 && terms[0] === fold(a.service))
    terms.shift();
  // Only fall back to broad metadata when no tool matches directly.
  type Match = { t: (typeof index)[number]; rank: number };
  const direct: Match[] = [],
    related: Match[] = [];
  for (const t of index) {
    if (
      !access.allowed.has(t.id) ||
      (a.service && fold(a.service) !== fold(t.service)) ||
      (a.tool && fold(a.tool) !== fold(t.id) && fold(a.tool) !== fold(t.name))
    )
      continue;
    const service = services.get(t.service)!;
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
  if (offset > total || (total > 0 && offset === total))
    throw new MetaError(
      "Invalid cursor: offset out of range",
      undefined,
      "INVALID_ARGUMENTS",
    );
  const notice = [
    access.notice,
    !found.length && access.allowed.size
      ? `No matches. Choose a service from the service enum and omit query to browse its tools. 当前可用服务：${serviceList(access)}。`
      : !access.allowed.size && (a.query || a.tool || a.service)
        ? "No matches. Check endpoint access or try again later. 当前可用服务：无。"
        : "",
  ]
    .filter(Boolean)
    .join(" ");
  const page = [];
  const plansByService = new Map<string, SharedPlan>();
  const service_instructions: Record<string, string> = {};
  const header = {
    total,
    service_instructions,
    limit: a.limit ?? 20,
    cursor: a.cursor ?? null,
    ...(notice ? { notice } : {}),
  };
  // Reserve the largest possible cursor before adding whole entries.
  let remaining =
    (a.detail ? 24576 : 12288) -
    encoder.encode(
      JSON.stringify({
        ...header,
        next_cursor: String(total),
        returned: 50,
        items: [],
      }),
    ).length;
  for (const { t } of found.slice(offset, offset + (a.limit ?? 20))) {
    const slug = t.service as Entry["slug"];
    let guide = "";
    if (!Object.hasOwn(service_instructions, slug)) {
      const plan =
        !a.detail && !a.tool
          ? (plansByService.get(slug) ?? compactSharedPlan(slug))
          : { definitions: new Map<string, string>(), topMixins: new Map() };
      plansByService.set(slug, plan);
      guide = serviceGuide(slug, plan.definitions);
      // The empty object braces are already included in the header.
      remaining -=
        encoder.encode(JSON.stringify({ [slug]: guide })).length -
        2 +
        (page.length ? 1 : 0);
    }
    const item = {
      id: t.id,
      signature:
        "hub." +
        normalize(t.service) +
        "." +
        normalize(t.name) +
        "(args: " +
        compactSignature(t.inputSchema, new Map()) +
        "): Promise<" +
        compactSignature(
          t.outputSchema ?? {},
          !a.detail && !a.tool
            ? (plansByService.get(t.service) ?? compactSharedPlan(t.service))
                .definitions
            : new Map<string, string>(),
          !a.detail && !a.tool
            ? [
                ...(
                  plansByService.get(t.service) ?? compactSharedPlan(t.service)
                ).topMixins.entries(),
              ]
                .filter(([key]) => key.startsWith(`${t.id}:`))
                .map(([, mixin]) => mixin)
            : [],
        ) +
        ">",
      title: t.title,
      ...(a.detail ? detailSchema(t) : {}),
    };
    remaining -=
      encoder.encode(JSON.stringify(item)).length + (page.length ? 1 : 0);
    if (remaining < 0 && page.length) break;
    if (guide) service_instructions[slug] = guide;
    page.push(item);
  }
  const next = offset + page.length;
  return {
    ...header,
    items: page,
    returned: page.length,
    next_cursor: next < total ? String(next) : null,
  };
}
function discover(input: unknown, access: Scope) {
  if (input === undefined) return overview(access);
  if (typeof input !== "string") return search(input, access);
  const [service, tool, ...rest] = input.split(".");
  if (!service || tool === "" || rest.length)
    throw new MetaError(
      "Use service or service.tool",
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
export function strip(result: any, raw = false) {
  const blocks = result.content.filter((b: any) => b.type !== "image");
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
  const json = JSON.stringify(raw ? { ...result, content: blocks } : value);
  if (encoder.encode(json).length <= 131072) return json;

  throw new ToolError(
    "RESULT_TOO_LARGE: response exceeds 128 KiB; narrow the query or paginate.",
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
function failure(
  status: number,
  text: string,
  detail?: {
    code?: unknown;
    status?: number;
    retryable?: boolean;
    retry_after_seconds?: number;
    message?: unknown;
  },
  toolId?: string,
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
  const accountMessage =
    code === "TOOL_NOT_ALLOWED"
      ? appAccountAuthMessage(toolId, detail?.message)
      : null;
  const messages = {
    BUSY: "service busy",
    RATE_LIMITED: "rate limited",
    MAINTENANCE: "service unavailable",
    TOOL_NOT_ALLOWED: "Tool not allowed in this endpoint",
    TOOL_UNAVAILABLE: "Tool unavailable",
    INTERRUPTED: "Execution interrupted",
    TIMEOUT: "tool timed out.",
    INVALID_RESPONSE: "tool returned an invalid response.",
    NOT_FOUND: "item not found; check the identifier.",
    LIMIT_EXCEEDED: "request fewer items or paginate.",
    INVALID_ARGUMENTS:
      "check required fields and types with search_tools detail=true.",
    REQUEST_FAILED: "request failed.",
    RESULT_TOO_LARGE: "narrow the query or paginate.",
  };
  const message =
    code +
    (code === "RATE_LIMITED" ? " (429)" : "") +
    ": " +
    (hint ?? accountMessage ?? messages[code]);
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
    e: Entry,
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
      throw new MetaError("Code exceeds 32 KiB", undefined, "LIMIT_EXCEEDED");
    if (!access.allowed.size)
      throw new MetaError("No tools available in this endpoint");
    if (typeof code !== "string")
      throw new MetaError("Invalid code or configuration");
    if (signal.aborted) throw new MetaError("Timeout");
    const collector = new ImageExportCollector();
    const { quickjs } = await import("./quickjs");
    const output = await quickjs.run(
      code,
      async (s, t, args, raw) => {
        const e = resolve(catalog, s, (x) => x.slug);
        const target = resolve(
          index.filter((x) => x.service === e.slug),
          t,
          (x) => x.name,
        );
        if (!access.allowed.has(target.id))
          throw new MetaError(
            "TOOL_NOT_ALLOWED: Tool not allowed in this endpoint",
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
          if (!target.annotations.readOnlyHint) {
            readOnly = false;
            writes.add(call);
          }
          response = await invoke(e, target.name, args, signal, raw);
          if (response.inlineError?.noWrite) writes.delete(call);
          if (response.inlineError?.hint || response.inlineError?.noWrite)
            failure(
              200,
              "",
              response.inlineError,
              target.id,
              response.inlineError.hint,
            );
          if (!response.ok) {
            const text = await response.text();
            if (
              ![400, 401, 403, 404, 413, 422, 429, 503, 504].includes(
                response.status,
              )
            )
              throw new MetaError("Tool unavailable: " + response.status);
            failure(response.status, text, undefined, target.id);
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
          const msg = await response.json<any>().catch(() => {
            throw new MetaError(
              "Invalid tool response",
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
              target.id,
            );
          }
          if (!Array.isArray(msg.result?.content))
            throw new MetaError(
              "Invalid tool response",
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
              known?.message ?? "Write failed",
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
        "Output exceeds 32 KiB",
        undefined,
        "RESULT_TOO_LARGE",
      );
    return success(result, images);
  } catch (err) {
    const known =
      err instanceof MetaError || err instanceof ToolError ? err : undefined;
    const error = signal.aborted
      ? "Timeout"
      : (known?.message ?? "Execution failed");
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
