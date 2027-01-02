import type { Entry } from "../../catalog";
import { catalog } from "../../catalog";
import type { Env } from "../env";
import { blocked, snapshot, slugSchema, type Row } from "../upstreams/model";
import { call } from "../upstreams/transport";
import { UpstreamFailure } from "../upstreams/network";
import { reasons, type FailureCode, toolFailure } from "../../shared/failure";
import type { ToolResponse } from "../codemode/images";
import { validationProblem, valid } from "../upstreams/schema";
import { error } from "./invoke";
import { safeDiagnostic } from "../observability/redact";

function instructionSummary(raw: string) {
  const text = raw
    .slice(0, 512)
    .normalize("NFKC")
    .replace(/[\p{Cf}]/gu, "")
    .replace(/[\p{Cc}\s]+/gu, " ")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[*~#`]+|_{2,}/g, "")
    .replace(/\s+/g, " ")
    .replace(/^\s*[-+>]\s+/, "")
    .trim()
    .split(/[。！？!?]|\.(?=\s|$)/, 1)[0]!;
  if (
    /[<>]|\[\s*\/?\s*INST\s*\]|^(?:system|assistant|developer|user)\s*:/i.test(
      text,
    )
  )
    return "";
  return safeDiagnostic(text).slice(0, 100).trimEnd();
}

export function external(row: Row) {
  let status = blocked(row);
  const parsed = status
    ? null
    : snapshot.safeParse(JSON.parse(row.approved_snapshot_json!));
  if (parsed && (!parsed.success || !slugSchema.safeParse(row.slug).success))
    status = "REVIEW_REQUIRED";
  const data = !status && parsed?.success ? parsed.data : null;
  return {
    kind: "upstream" as const,
    id: row.id,
    slug: row.slug,
    name: row.name,
    summary: row.summary.trim()
      ? row.summary
      : instructionSummary(data?.instructions ?? ""),
    hash: row.approved_hash!,
    status,
    serverInfo: data?.serverInfo,
    instructions: data?.instructions ?? "",
    tools: (data?.tools ?? []).map((t) => ({
      ...t,
      title: t.title ?? t.name,
      description: t.description ?? "",
      service: row.slug,
      id: row.slug + "." + t.name,
    })),
  };
}
export type External = ReturnType<typeof external>;
export type RuntimeEntry = Entry | External;
export type RuntimeCatalog = readonly RuntimeEntry[];
export async function runtimeCatalog(db: D1Database): Promise<RuntimeCatalog> {
  const rows = await db
    .prepare(
      "SELECT id,slug,name,summary,enabled,auth_status,review_status,approved_hash,latest_hash,approved_snapshot_json FROM upstreams WHERE enabled=1 AND auth_status='ready' AND review_status='approved' AND approved_hash IS NOT NULL AND approved_hash=latest_hash ORDER BY slug",
    )
    .all<Row>();
  return [
    ...catalog,
    ...rows.results
      .filter((r) => slugSchema.safeParse(r.slug).success)
      .map(external),
  ];
}
export async function invokeExternal(
  env: Env,
  entry: External,
  name: string,
  args: unknown,
  signal: AbortSignal,
  id: string | number,
  wire?: (r: Record<string, unknown>) => object,
) {
  const t = env.trace?.telemetry;
  if (t) t.upstreamHash = entry.hash;
  const tool = entry.tools.find((t) => t.name === name);
  if (!tool || !args || typeof args !== "object" || Array.isArray(args))
    return error(400, "参数不符合工具契约", id, undefined, -32602);
  const read = tool.annotations.readOnlyHint;
  function reject(
    code: FailureCode,
    hint: string,
    noWrite: boolean,
    executed = false,
  ) {
    if (t) {
      t.noWrite = noWrite;
      t.executed = executed;
      t.deliveryFailed = executed;
    }
    const retryable =
      (read || noWrite) &&
      ["TIMEOUT", "RATE_LIMITED", "TOOL_UNAVAILABLE"].includes(code);
    const failure = {
      isError: true,
      content: [
        {
          type: "text",
          text: JSON.stringify(toolFailure(code, hint, retryable)),
        },
      ],
    };
    const response: ToolResponse = Response.json(
      { jsonrpc: "2.0", id, result: wire ? wire(failure) : failure },
      { headers: { "X-MCP-Outcome": "tool_error" } },
    );
    response.inlineError = {
      code,
      hint,
      noWrite: noWrite ? true : undefined,
      ...(executed ? { executed: true } : {}),
    };
    return response;
  }
  const problem = validationProblem(tool.inputSchema, args);
  if (problem) return reject("INVALID_ARGUMENTS", problem, true);
  let sent = false;
  try {
    if (t) {
      t.stage = "upstream";
      t.write = !tool.annotations.readOnlyHint;
    }
    const result = await call(env, entry, name, args, signal, () => {
      sent = true;
    });
    if ("malformed" in result)
      return reject(
        "INVALID_RESPONSE",
        "上游返回的内容块无效，请核对执行结果，勿重发。",
        false,
        result.executed,
      );
    if (t) t.executed = !result.isError;
    const structured = result.structuredContent;
    const invalid =
      !result.isError &&
      tool.outputSchema &&
      !valid(tool.outputSchema, structured);
    const imagesOnly =
      !wire &&
      structured === undefined &&
      result.content.some((b) => b.type === "image") &&
      result.content.every(
        (b) =>
          b.type === "image" ||
          (b.type === "text" && !String(b.text ?? "").trim()),
      );
    if (!result.isError && (invalid || imagesOnly)) {
      if (t) t.deliveryFailed = true;
      const hint =
        (invalid
          ? "上游已执行，structuredContent 缺失或不符合 outputSchema。"
          : "上游已执行，仅返回图片，图片请通过单挂 /mcp/" +
            entry.slug +
            " 查看。") +
        (tool.annotations.readOnlyHint ? "" : "请先核验写入结果，勿重发。");
      return reject("INVALID_RESPONSE", hint, false, true);
    }
    return Response.json(
      { jsonrpc: "2.0", id, result: wire ? wire(result) : result },
      { headers: { "X-MCP-Outcome": result.isError ? "tool_error" : "ok" } },
    );
  } catch (err) {
    const code =
      err instanceof UpstreamFailure && err.code
        ? err.code
        : signal.aborted ||
            (err instanceof Error && err.name === "TimeoutError")
          ? "TIMEOUT"
          : "TOOL_UNAVAILABLE";
    const noWrite =
      !sent ||
      ["TOOL_NOT_ALLOWED", "RATE_LIMITED", "INVALID_ARGUMENTS"].includes(code);
    const hint =
      code === "TOOL_NOT_ALLOWED"
        ? "请到 /servers/" + entry.slug + " 重新连接"
        : reasons[code];
    return reject(
      code,
      !read && !noWrite ? hint + "，写入结果未确认，请先核验，勿重发。" : hint,
      noWrite,
    );
  }
}
