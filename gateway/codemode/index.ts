import { redact } from "../observability/redact";
import { deliveries, flags, type Telemetry } from "../observability/telemetry";
import { accountHint, writeWarning } from "../adapters/failures";
import { failureCode, reasons } from "../../shared/failure";
import { codeMode } from "../../shared/tools";
import { toolPolicy } from "../../shared/mcp";
import {
  jsonBytes,
  searchPageBudget as budget,
} from "../../shared/search-budget";
import { fileId, linkId } from "../../shared/files";
import { keywords } from "../../shared/tool-keywords";
import { MetaError, ToolError, type Call } from "./errors";
import {
  createSpill,
  OVERFLOW_POLICY,
  type SpillSink,
  type OverflowInfo,
} from "./overflow";
import index from "../../catalog/tools.json";
import { catalog, meta, type Entry } from "../../catalog";
import { callId, traceId } from "../observability/ids";
import { platformTools } from "../../shared/platform-tools";
import { wireInputs, searchArgs } from "../../shared/tools";
import type { RuntimeEntry, External } from "../mcp/runtime";
import { scope, type Scope } from "../mcp/scope";
import {
  formatServices,
  normalize,
  overview,
  projectHub,
} from "../../shared/wire-catalog";
export { formatServices } from "../../shared/wire-catalog";
const all = scope();
export { hub } from "../../shared/tools";
function serviceList(access: Scope) {
  return formatServices(overview(access.entries ?? catalog, access));
}
export function hubTools(access: Scope) {
  return projectHub(wireInputs, index, access.entries ?? catalog, access);
}
import {
  renderTools,
  fitExternal,
  type DiscoveryTool,
  type Stage,
} from "./schema-render";
export { signature } from "./schema-render";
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
const aliases: Record<string, string> = {
  files: "临时储物柜 文件 文件暂存 file storage",
  "tomato-novel": "番茄 番茄小说 fanqie novel",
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
function serviceGuide(instructions: string) {
  const base = [...instructions];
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
  telemetry?: Telemetry,
  receipt?: { call_id: string; trace_id: string; duration_ms: number },
) {
  // A nonempty page adds one comma in place of the wrapper's two braces.
  const reserved = receipt ? jsonBytes({ call_meta: receipt }) - 1 : 0;
  const fits = (page: object) => jsonBytes(page) + reserved <= budget;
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
  const aliasesFor = (slug: string) => [
    fold(slug),
    ...fold(
      searchServices.get(slug)?.names ??
        access.entries?.find((e) => e.slug === slug)?.name ??
        "",
    ).split(/\s+/),
  ];
  const redundant = a.service ? aliasesFor(a.service) : [];
  const terms = fold(a.query ?? "")
    .split(/\s+/)
    .filter((term) => term && !redundant.includes(term));
  const exact = terms.length === 1 ? terms[0] : undefined;
  const intent = terms.join("").replaceAll("_", "");
  const feedback =
    !a.service &&
    /^(?:安灯|投诉|工具(?:故障|问题|反馈)|反馈工具|问题反馈|摩擦|缺少能力|能力缺口|(?:report)?(?:bug|andon))$/.test(
      intent,
    );
  const platformName = fold(a.tool ?? exact ?? "").replace(/^hub\./, "");
  const platform =
    ["run_code", "search_tools", ...platformTools.map((t) => t.name)].find(
      (n) => n === platformName,
    ) ?? (/^(查调用|调用日志)$/.test(intent) ? "inspect_calls" : undefined);
  const matches = (source: string, term: string) =>
    /^[a-z0-9_]+$/.test(term)
      ? source
          .split(/[^a-z0-9_]+/)
          .some(
            (word) =>
              word === term ||
              (!term.includes("_") &&
                word.split("_").some((part) => stem(part) === stem(term))),
          )
      : source.includes(term);
  const exactId =
    a.tool &&
    a.service &&
    definitions.find(
      (t) =>
        t.service === a.service &&
        t.name === a.tool &&
        access.allowed.has(t.id),
    );
  // Only fall back to broad metadata when no tool matches directly.
  type Match = { t: DiscoveryTool; rank: number };
  const direct: Match[] = [],
    related: Match[] = [];
  for (const t of definitions) {
    if (
      (exactId && t !== exactId) ||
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
    const name = fold(t.name),
      slug = fold(t.service);
    const primary = fold([t.name, t.title, keywords[t.id]].join(" "));
    const haystack = fold(
      [
        ...(a.service ? [] : [t.service, t.id, service.names]),
        t.name,
        t.description,
        t.title,
        keywords[t.id],
      ].join(" "),
    );
    const extra = terms.filter(
      (term) => !matches(haystack, term) && term !== fold(t.id),
    );
    if (
      extra.length &&
      (a.service ||
        !extra.every((term) => matches(fold(service.metadata), term)))
    )
      continue;
    const rank =
      exact === fold(t.id) || exact === name
        ? 5
        : exact === slug || (exact && aliasesFor(t.service).includes(exact))
          ? 4
          : name
                .split("_")
                .every((part) =>
                  terms.some((term) => stem(term) === stem(part)),
                )
            ? 3
            : terms.length && terms.every((term) => matches(primary, term))
              ? 2
              : terms.some((term) => matches(primary, term))
                ? 1
                : 0;
    const words = primary.split(/\s+/);
    const bonus =
      rank >= 4
        ? 0
        : (exact && service.metadata.split(/\s+/).includes(exact) ? 0.25 : 0) +
          (terms.some((term) => words.includes(term)) ? 0.5 : 0) +
          (terms.some((term) => fold(t.title).includes(term)) ? 0.125 : 0);
    (extra.length ? related : direct).push({ t, rank: rank + bonus });
  }
  const precise = direct.filter((m) => m.rank >= 4);
  const found = (
    platform || feedback
      ? []
      : precise.length
        ? precise
        : direct.length
          ? direct
          : related
  ).sort((a, b) => b.rank - a.rank);
  const total = found.length,
    offset = Number(a.cursor ?? 0);
  if (offset > total || (total > 0 && offset === total))
    throw new MetaError(
      "cursor 超出范围，请沿用上页 next_cursor 和筛选条件",
      undefined,
      "INVALID_ARGUMENTS",
    );
  const notice = platform
    ? platform + " 已是顶层工具，可直接调用。"
    : feedback
      ? "记录本平台工具问题或改进建议可用顶层 report_andon，查调用用 inspect_calls。"
      : intent === "反馈" && !a.service
        ? "音乐推荐反馈与平台工具问题不同，后者由顶层 report_andon 记录。"
        : !found.length && access.allowed.size
          ? `未找到工具，请选择 service 枚举中的服务并省略 query 浏览。 当前可用服务：${serviceList(access)}。`
          : !access.allowed.size && (a.query || a.tool || a.service)
            ? "未找到工具，请核对入口授权。 当前可用服务：无。"
            : "";
  const limit = a.limit ?? 20;
  const candidates = found.slice(offset, offset + limit).map(({ t }) => t);
  const external = new Map(
    (access.entries ?? []).flatMap((e) =>
      e.kind === "upstream"
        ? [[e.slug, serviceGuide(e.instructions)] as const]
        : [],
    ),
  );
  function renderPage(count: number, stage?: Stage, width?: number) {
    const selected = candidates.slice(0, count);
    const service_instructions = Object.fromEntries(
      [...new Set(selected.map((t) => t.service))].map((slug) => [
        slug,
        external.get(slug) ??
          serviceGuide(meta[slug as Entry["slug"]].instructions ?? ""),
      ]),
    );
    const { notice: warning, ...content } = renderTools(
      selected,
      !!a.detail,
      external,
      stage,
      width,
    );
    const message = [notice, warning].filter(Boolean).join(" ");
    const next = offset + count;
    return {
      total,
      service_instructions,
      limit,
      cursor: a.cursor ?? null,
      ...(message ? { notice: message } : {}),
      ...content,
      returned: count,
      next_cursor: next < total ? String(next) : null,
    };
  }
  function recorded(
    page: ReturnType<typeof renderPage> & { omitted_tools?: string[] },
    stage: string,
  ) {
    if (
      a.service &&
      a.detail &&
      stage !== "full" &&
      page.next_cursor !== null
    ) {
      let remaining =
        budget - reserved - jsonBytes({ ...page, omitted_tools: [] });
      const names: string[] = [];
      for (const { t } of found.slice(offset + page.returned)) {
        remaining -= jsonBytes(t.name) + (names.length ? 1 : 0);
        if (remaining < 0) break;
        names.push(t.name);
      }
      if (names.length) page.omitted_tools = names;
    }
    if (telemetry) {
      const size = jsonBytes(page) + reserved;
      telemetry.discovery = {
        candidates: found.map(({ t, rank }) => ({ id: t.id, rank })),
        offset,
        limit,
        total,
        returned: page.returned,
        truncated: page.next_cursor !== null,
        stage,
        budget,
        bytes: size,
      };
      if (size >= budget * 0.9 || stage !== "full")
        telemetry.flags |= flags.limit;
    }
    return page;
  }
  let page = renderPage(candidates.length);
  if (fits(page)) return recorded(page, "full");
  let low = 2,
    high = candidates.length - 1;
  if (candidates.length > 1) page = renderPage(1);
  if (!fits(page)) {
    if (candidates[0] && external.has(candidates[0].service)) {
      const reduced = fitExternal(
        !!a.detail,
        (stage, width) => renderPage(1, stage, width),
        fits,
      );
      if (reduced) return recorded(reduced, "external");
    }
    throw new MetaError(
      "发现页超过 24 KiB，请精简工具定义或用 detail=false 浏览。",
      undefined,
      "RESULT_TOO_LARGE",
    );
  }
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const trial = renderPage(mid);
    if (fits(trial)) {
      page = trial;
      low = mid + 1;
    } else high = mid - 1;
  }
  return recorded(page, "reduced");
}
function discover(input: unknown, access: Scope, telemetry?: Telemetry) {
  if (input === undefined) return overview(access.entries ?? catalog, access);
  if (typeof input !== "string")
    return search(input, access, undefined, telemetry);
  const dot = input.indexOf(".");
  const service = dot < 0 ? input : input.slice(0, dot);
  const tool = dot < 0 ? undefined : input.slice(dot + 1);
  if (!service || tool === "")
    throw new MetaError(
      "请使用 service 或 service.tool",
      undefined,
      "INVALID_ARGUMENTS",
    );
  const page = search(
    { service, tool, detail: !!tool, limit: 50 },
    access,
    undefined,
    telemetry,
  );
  if (tool) {
    if (page.total > 1)
      return {
        ...page,
        notice: "请按大小写选择完整工具 ID。 " + (page.notice ?? ""),
      };
    const item = page.items[0];
    return item
      ? {
          ...item,
          ...(page.shared_types ? { shared_types: page.shared_types } : {}),
          ...(page.notice
            ? {
                notice:
                  page.notice +
                  " 完整定义见 /mcp/" +
                  service +
                  " 的 tools/list。",
              }
            : {}),
        }
      : null;
  }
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
function serializeToolResult(result: ToolResult, raw: boolean) {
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
  return {
    json,
    bytes: encoder.encode(json),
    text: !raw && typeof value === "string" ? value : undefined,
  };
}
function oversizedTool(overflow?: OverflowInfo) {
  return new ToolError(
    "RESULT_TOO_LARGE: 响应超过 128 KiB，" +
      (overflow
        ? `原文已存入 ${overflow.file_id}，请用 files.get_file 分段读取。`
        : "超过可转存上限或不可转存，请缩小查询范围或分页。"),
    "RESULT_TOO_LARGE",
    undefined,
    overflow,
  );
}
export function strip(result: ToolResult, raw = false) {
  const { json, bytes } = serializeToolResult(result, raw);
  if (bytes.length > OVERFLOW_POLICY.toolInlineBytes) throw oversizedTool();
  return json;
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
    id?: string,
  ) => Promise<Response>,
  access: Scope = all,
  parent?: AbortSignal,
  reload?: (
    id: string,
    signal: AbortSignal,
  ) => Promise<StagedImage | undefined>,
  sink?: SpillSink,
  telemetry?: Telemetry,
  context?: {
    trace_id: string;
    calls: Call[];
    platform: (name: string, args: object, id: string) => Promise<Response>;
  },
) {
  const calls: Call[] = context?.calls ?? [];
  const writes = new Set<Call>();
  function writeOutcome() {
    if (!telemetry) return;
    telemetry.write = writes.size > 0;
    telemetry.applied = Array.from(writes).some(
      (c) => c.status === "succeeded",
    );
    telemetry.uncertain = Array.from(writes).some(
      (c) => c.status === "unconfirmed",
    );
  }

  let readOnly = true;
  const stop = new AbortController();
  const signal = AbortSignal.any([
    AbortSignal.timeout(codeMode.timeoutMs),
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
    if (!access.allowed.size && !context)
      throw new MetaError("此入口暂无可用工具");
    if (typeof code !== "string") throw new MetaError("代码或配置无效");
    if (signal.aborted) throw new MetaError("调用超时");
    const spill =
      sink && access.allowed.has("files.get_file")
        ? createSpill(sink, signal)
        : undefined;
    const collector = new ImageExportCollector();
    const { quickjs } = await import("./quickjs");
    if (telemetry) telemetry.logs = [];
    const output = await quickjs.run(
      code,
      async (s, t, args, raw) => {
        const e =
          s === "hub" && context
            ? { kind: "hub" as const, slug: "hub" as const }
            : resolve<RuntimeEntry>(
                [...(access.entries ?? catalog)],
                s,
                (x) => x.slug,
              );
        const target =
          e.kind === "hub"
            ? resolve(
                platformTools.map((p) => ({ ...p, id: "hub." + p.name })),
                t,
                (p) => p.name,
              )
            : resolve<DiscoveryTool>(
                e.kind === "upstream"
                  ? e.tools
                  : index.filter((x) => x.service === e.slug),
                t,
                (x) => x.name,
              );
        if (e.kind !== "hub" && !access.allowed.has(target.id))
          throw new MetaError(
            "TOOL_NOT_ALLOWED: 请核对入口授权或账号连接",
            undefined,
            "TOOL_NOT_ALLOWED",
          );

        const began = Date.now(),
          id = callId();
        const call: Call = {
          call_id: id,
          duration_ms: 0,
          seq: calls.length + 1,
          tool: target.id,
          status: "unconfirmed",
        };
        calls.push(call);
        async function deliver(result: ToolResult) {
          const { json, bytes, text } = serializeToolResult(result, raw);
          const telemetry = response && deliveries.get(response);
          if (
            telemetry &&
            bytes.length >= OVERFLOW_POLICY.toolInlineBytes * 0.9
          )
            telemetry.flags |= flags.limit;
          if (bytes.length <= OVERFLOW_POLICY.toolInlineBytes) return json;
          if (telemetry) {
            telemetry.deliveryFailed = true;
            telemetry.executed = true;
          }
          call.code = "RESULT_TOO_LARGE";
          if (!spill || e.slug === "files") throw oversizedTool();
          const overflow =
            text === undefined
              ? await spill(bytes, "application/json", call.tool)
              : await spill(encoder.encode(text), "text/plain", call.tool);
          if (overflow) {
            call.overflow_file_id = overflow.file_id;
            telemetry?.overflow.push(overflow.file_id);
          }
          throw oversizedTool(overflow);
        }
        let response: ToolResponse | undefined;
        try {
          signal.throwIfAborted();
          if (!args || typeof args !== "object" || Array.isArray(args))
            failure(400, "");
          if (!toolPolicy(target.annotations).allowReplay) {
            readOnly = false;
            writes.add(call);
          }
          response =
            e.kind === "hub"
              ? await context!.platform(target.name, args, id)
              : await invoke(e, target.name, args, signal, raw, id);
          if (response.inlineError?.executed) {
            call.status = "succeeded";
            call.code = response.inlineError.code;
          }
          if (response.inlineError?.noWrite) writes.delete(call);
          if (
            response.inlineError &&
            ((response.inlineError.noWrite && e.slug === "files") ||
              (e.kind === "upstream" &&
                (!writes.has(call) || response.inlineError.executed)))
          ) {
            const { code, hint } = response.inlineError;
            throw new ToolError(code + ": " + (hint ?? reasons[code]), code);
          }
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
                (e.kind === "upstream" || e.kind === "hub"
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
            return await deliver({ structuredContent, content });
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
            if (e.kind === "upstream")
              throw new ToolError(
                "REQUEST_FAILED: 上游报告失败，请用 inspect_calls 核对 " + id,
                "REQUEST_FAILED",
              );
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
          if (e.kind === "upstream") {
            const content = msg.result.content.filter(
              (b) => b.type !== "image",
            );
            const omitted_images = msg.result.content.length - content.length;
            if (omitted_images) {
              const notice = {
                omitted_images,
                notice:
                  "已省略 " +
                  omitted_images +
                  " 张图片，查看图片请用单挂 /mcp/" +
                  e.slug,
              };
              const result = { ...msg.result, content, ...notice };
              return await deliver(
                raw
                  ? result
                  : {
                      ...result,
                      structuredContent: {
                        ...notice,
                        ...(msg.result.structuredContent
                          ? { structuredContent: msg.result.structuredContent }
                          : { content }),
                      },
                    },
              );
            }
          }
          return await deliver(msg.result);
        } catch (err) {
          if (
            e.kind === "hub" &&
            err instanceof MetaError &&
            ["INVALID_ARGUMENTS", "NOT_FOUND"].includes(err.code)
          ) {
            writes.delete(call);
            err = new ToolError(err.message, err.code);
          }
          const known =
            err instanceof MetaError || err instanceof ToolError
              ? err
              : undefined;
          if (known) known.call_id = id;
          if (
            writes.has(call) &&
            !(e.kind === "upstream" && response?.inlineError?.executed)
          ) {
            call.code =
              known?.code ?? (signal.aborted ? "TIMEOUT" : "TOOL_UNAVAILABLE");
            const overflow =
              call.overflow_file_id && err instanceof ToolError
                ? err.overflow
                : undefined;
            const failure = new MetaError(
              known?.message ?? "写入响应异常",
              undefined,
              call.code,
              undefined,
              !overflow,
              overflow,
            );
            failure.call_id = id;
            throw failure;
          }
          if (!signal.aborted && call.status !== "succeeded") {
            call.status = "failed";
            call.code = known?.code ?? "TOOL_UNAVAILABLE";
          }
          throw err;
        } finally {
          call.duration_ms = Date.now() - began;
        }
      },
      signal,
      access.map,
      (input) => discover(input, access, telemetry),
      spill ? OVERFLOW_POLICY.maxSpillBytes : OVERFLOW_POLICY.finalInlineBytes,
      telemetry,
      {
        trace_id: context?.trace_id ?? traceId(),
        calls,
        platform: context ? platformTools.map((t) => t.name) : [],
      },
    );
    const failed_calls = calls
      .filter((c) => c.status === "failed")
      .map(({ seq, tool, code }) => ({ seq, tool, code }));
    writeOutcome();
    if (telemetry) {
      telemetry.executed = true;
      if (failed_calls.length) telemetry.flags |= flags.swallowed;
    }
    const result = failed_calls.length ? { ...output, failed_calls } : output;
    // Export mutates image references. Keep the original JSON for standalone files.
    const rawBytes = encoder.encode(JSON.stringify(result));
    if (telemetry && rawBytes.length >= OVERFLOW_POLICY.finalInlineBytes * 0.9)
      telemetry.flags |= flags.limit;
    if (rawBytes.length <= OVERFLOW_POLICY.finalInlineBytes) {
      const images = await collector.export(
        output.value,
        reload ? (id) => reload(id, signal) : undefined,
      );
      if (
        !images.length ||
        encoder.encode(JSON.stringify(result)).length <=
          OVERFLOW_POLICY.finalInlineBytes
      )
        return success(result, images);
    }
    const filesOnly =
      calls.length > 0 && calls.every((c) => c.tool.startsWith("files."));
    const overflow =
      !filesOnly && (await spill?.(rawBytes, "application/json"));
    if (!overflow)
      throw new MetaError(
        filesOnly && spill
          ? "输出超过 32 KiB，超过可转存上限或不可转存，请缩小 max_chars 或在脚本内筛选后返回"
          : "输出超过 32 KiB，超过可转存上限或不可转存，请减少返回字段或日志",
        undefined,
        "RESULT_TOO_LARGE",
      );
    if (telemetry) {
      const safe = redact(new TextDecoder().decode(rawBytes), telemetry.issued);
      telemetry.overflowOriginal = {
        bytes: rawBytes.length,
        head: safe.slice(0, 1024),
        tail: safe.slice(-1024),
      };
    }
    return {
      ...success({
        value: null,
        logs: [],
        ...(failed_calls.length ? { failed_calls } : {}),
        truncated: true,
        overflow,
      }),
      isError: false,
    };
  } catch (err) {
    writeOutcome();
    if (telemetry?.executed) telemetry.deliveryFailed = true;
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
      Array.from(writes, (c) =>
        writeWarning(c.tool, c.status === "succeeded", access.allowed),
      ),
    );
    const failure = new MetaError(
      [error, ...checks].join(" "),
      receipt,
      signal.aborted ? "TIMEOUT" : (known?.code ?? "TOOL_UNAVAILABLE"),
      signal.aborted || !replaySafe ? undefined : known?.retry_after_seconds,
      replaySafe,
      known?.overflow,
    );
    if (!signal.aborted && known?.call_id) failure.call_id = known.call_id;
    throw failure;
  } finally {
    stop.abort();
  }
}
