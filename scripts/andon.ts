import { execFileSync } from "node:child_process";
import { lstatSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { unpack } from "../gateway/observability/gzip";

const dbName = "mcp-hub-solo";
const configPath = "gateway/wrangler.jsonc";
const idPattern = /^[\w-]{1,64}$/;
const commitPattern = /^[0-9a-f]{7,40}$/i;
const hexPattern = /^(?:[0-9a-f]{2})+$/i;

export const reportStatuses = [
  "open",
  "investigating",
  "resolved",
  "closed",
  "duplicate",
] as const;
export const closeStatuses = ["resolved", "closed", "duplicate"] as const;
export const segmentFields = [
  "args",
  "code",
  "result",
  "logs",
  "error_detail",
  "discovery",
] as const;

export type ReportStatus = (typeof reportStatuses)[number];
export type CloseStatus = (typeof closeStatuses)[number];
export type SegmentField = (typeof segmentFields)[number];

import { friction, frictionSql } from "../gateway/observability/friction";
export type AndonCommand =
  | { kind: "friction"; local: boolean }
  | {
      kind: "list";
      local: boolean;
      status: ReportStatus | "all";
      limit: number;
    }
  | {
      kind: "show";
      local: boolean;
      id: string;
      exportPath?: string;
    }
  | {
      kind: "close";
      local: boolean;
      id: string;
      status: CloseStatus;
      commit?: string;
      note?: string;
      duplicateOf?: string;
      resolvedVersion?: string;
    }
  | {
      kind: "reopen";
      local: boolean;
      id: string;
      note?: string;
    };

export type D1Runner = (
  sqlText: string,
  local: boolean,
) => Record<string, unknown>[];

type ReportRow = {
  id: string;
  title: string;
  summary: string;
  outcome: string;
  status: ReportStatus;
  endpoint: string;
  occurrence_count: number;
  call_ids_json: string;
  workaround_call_ids_json: string;
  trace_ids_json: string;
  services_json: string;
  tools_json: string;
  tags_json: string;
  overflow_files_json: string;
  error_fingerprint: string | null;
  user_intent: string | null;
  expected: string | null;
  workaround: string | null;
  suggested_fix: string | null;
  client_context: string | null;
  build_version: string | null;
  mcp_version: string | null;
  resolution_note: string | null;
  fix_commit: string | null;
  duplicate_of: string | null;
  resolved_at: number | null;
  resolved_version: string | null;
  created_at: number;
  updated_at: number;
};

type EvidenceRow = {
  call_id: string;
  endpoint: string;
  trace_id: string;
  log_json: string;
  events_json: string;
  spans_json: string | null;
  overflow_files_json: string | null;
  sizes_json: string | null;
  stored_bytes: number;
  live_log_exists: number;
  live_payload_exists: number;
  args_gz_hex: string | null;
  code_gz_hex: string | null;
  result_gz_hex: string | null;
  logs_gz_hex: string | null;
  error_detail_gz_hex: string | null;
  discovery_gz_hex: string | null;
};

type ChainStep = {
  id: string;
  service: string | null;
  tool: string | null;
  status: string | null;
  code: string | null;
  stage: string | null;
  duration_ms: number | null;
  write_effect: string | null;
  delivery_status: string | null;
};

export type DecodedEvidence = {
  call_id: string;
  endpoint: string;
  trace_id: string;
  call: Record<string, unknown>;
  events: unknown[];
  spans: unknown[];
  overflow_files: string[];
  sizes: Record<string, unknown>;
  stored_bytes: number;
  live_log_exists: boolean;
  live_payload_exists: boolean;
  segments: Partial<Record<SegmentField, string>>;
};

export type AndonBundle = {
  report: ReportRow;
  regression_call_ids: string[];
  evidence: DecodedEvidence[];
  failure: ChainStep[];
  workaround: ChainStep[];
  only_failure: ChainStep[];
  only_workaround: ChainStep[];
};

const statusSet = new Set<string>(reportStatuses);
const closeStatusSet = new Set<string>(closeStatuses);

function fail(message: string): never {
  throw Error(`andon/invalid ${message}`);
}

export function sqlLiteral(value: string): string {
  if (value.includes("\0")) fail("字符串不能包含 NUL 字节");
  if (!value.length) return "''";
  const hex = Buffer.from(value, "utf8").toString("hex").toUpperCase();
  return `CAST(X'${hex}' AS TEXT)`;
}

function assertId(value: string, label = "andon_id"): string {
  if (!idPattern.test(value))
    fail(`${label} 格式无效，仅允许字母、数字、下划线与连字符（1-64 位）`);
  return value;
}

function assertExportPath(rawPath: string): string {
  if (!rawPath || rawPath.includes("\0")) fail("--export 路径无效");
  if (extname(rawPath) !== ".md") fail("--export 路径必须以 .md 结尾");
  const abs = resolve(rawPath);
  const tmpRoot = realpathSync("/tmp");
  let parentReal: string;
  try {
    parentReal = realpathSync(dirname(abs));
  } catch {
    fail("--export 父目录不存在");
  }
  const normalized = join(parentReal, abs.slice(dirname(abs).length + 1));
  if (!normalized.startsWith(tmpRoot + "/"))
    fail("--export 仅允许写入 /tmp/ 下的 Markdown 文件");
  try {
    const stat = lstatSync(normalized);
    if (!stat.isFile()) fail("--export 目标不是普通文件（拒绝符号链接）");
  } catch (err) {
    if (!(err instanceof Error && "code" in err && err.code === "ENOENT"))
      throw err;
  }
  return normalized;
}

function takeValue(argv: string[], index: number, flag: string): string {
  const next = argv[index + 1];
  if (next === undefined || next.startsWith("--")) fail(`${flag} 缺少参数值`);
  return next;
}

export function parseArgs(argv: string[]): AndonCommand {
  const sub = argv[0];
  if (!sub || !["list", "friction", "show", "close", "reopen"].includes(sub))
    fail(
      "用法: andon.ts <list|friction|show|close|reopen> ...（状态: open|investigating|resolved|closed|duplicate）",
    );
  let local = false;
  const positionals: string[] = [];
  const options = new Map<string, string>();
  for (let i = 1; i < argv.length; i++) {
    const token = argv[i]!;
    if (token === "--local") {
      local = true;
      continue;
    }
    if (token === "--remote") {
      local = false;
      continue;
    }
    if (token.startsWith("--")) {
      const eq = token.indexOf("=");
      if (eq > 0) {
        options.set(token.slice(0, eq), token.slice(eq + 1));
      } else {
        options.set(token, takeValue(argv, i, token));
        i++;
      }
      continue;
    }
    positionals.push(token);
  }
  const rejectUnknown = (allowed: string[]) => {
    for (const key of options.keys())
      if (!allowed.includes(key)) fail(`未知参数 ${key}`);
  };
  if (sub === "friction") {
    rejectUnknown([]);
    if (positionals.length) fail("friction 不接受位置参数");
    return { kind: "friction", local };
  }
  if (sub === "list") {
    rejectUnknown(["--status", "--limit"]);
    if (positionals.length) fail("list 不接受位置参数");
    const status = options.get("--status") ?? "open";
    if (status !== "all" && !statusSet.has(status))
      fail(
        `无效状态 ${status}，请使用 open|investigating|resolved|closed|duplicate|all`,
      );
    const limitRaw = options.get("--limit") ?? "20";
    if (!/^[1-9]\d{0,2}$/.test(limitRaw) || Number(limitRaw) > 500)
      fail("--limit 必须为 1-500 的正整数");
    return {
      kind: "list",
      local,
      status: status as ReportStatus | "all",
      limit: Number(limitRaw),
    };
  }
  if (positionals.length !== 1) fail(`${sub} 需要且仅需一个 andon_id`);
  const id = assertId(positionals[0]!);
  if (sub === "show") {
    rejectUnknown(["--export"]);
    const rawExport = options.get("--export");
    return {
      kind: "show",
      local,
      id,
      ...(rawExport !== undefined
        ? { exportPath: assertExportPath(rawExport) }
        : {}),
    };
  }
  if (sub === "reopen") {
    rejectUnknown(["--note"]);
    const note = options.get("--note");
    if (note !== undefined && note.includes("\0"))
      fail("--note 含非法 NUL 字节");
    return {
      kind: "reopen",
      local,
      id,
      ...(note !== undefined ? { note } : {}),
    };
  }
  rejectUnknown([
    "--status",
    "--commit",
    "--note",
    "--duplicate-of",
    "--resolved-version",
  ]);
  const status = options.get("--status");
  if (!status || !closeStatusSet.has(status))
    fail("close 必须指定 --status resolved|closed|duplicate");
  const commit = options.get("--commit");
  if (commit !== undefined && !commitPattern.test(commit))
    fail("--commit 必须为 7-40 位十六进制 SHA");
  const note = options.get("--note");
  if (note !== undefined && note.includes("\0")) fail("--note 含非法 NUL 字节");
  const duplicateOf = options.get("--duplicate-of");
  if (duplicateOf !== undefined) {
    assertId(duplicateOf, "--duplicate-of");
    if (duplicateOf === id) fail("--duplicate-of 不能指向自身");
    if (status !== "duplicate")
      fail("仅当 --status duplicate 时可指定 --duplicate-of");
  }
  const resolvedVersion = options.get("--resolved-version");
  if (status === "resolved" && !resolvedVersion)
    fail(
      "close --status resolved 必须显式传入 --resolved-version <worker-version-id>（可通过 wrangler deployments list --config gateway/wrangler.jsonc 或 Worker Version Metadata 获取当前线上版本 ID，严禁用 Git SHA 替代）",
    );
  if (resolvedVersion !== undefined && !/^[\w.-]{1,128}$/.test(resolvedVersion))
    fail("--resolved-version 格式无效");
  return {
    kind: "close",
    local,
    id,
    status: status as CloseStatus,
    ...(commit !== undefined ? { commit } : {}),
    ...(note !== undefined ? { note } : {}),
    ...(duplicateOf !== undefined ? { duplicateOf } : {}),
    ...(resolvedVersion !== undefined ? { resolvedVersion } : {}),
  };
}

export function buildWranglerArgs(sqlText: string, local: boolean): string[] {
  return [
    "d1",
    "execute",
    dbName,
    local ? "--local" : "--remote",
    "--json",
    "--config",
    configPath,
    "--env-file",
    "/dev/null",
    "--command",
    sqlText,
  ];
}

export function buildWranglerEnv(
  base: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  return {
    ...base,
    WRANGLER_SEND_METRICS: "false",
    WRANGLER_WRITE_LOGS: "false",
  };
}

export function parseD1Json(raw: string): Record<string, unknown>[] {
  const parsed = JSON.parse(raw) as unknown;
  if (!Array.isArray(parsed) || !parsed.length)
    fail("wrangler D1 返回结果格式异常");
  const first = parsed[0] as {
    success?: boolean;
    error?: string;
    results?: unknown;
  };
  if (first.success === false) fail(first.error ?? "D1 查询执行失败");
  if (!Array.isArray(first.results)) return [];
  return first.results as Record<string, unknown>[];
}

export function runWranglerD1(
  sqlText: string,
  local: boolean,
): Record<string, unknown>[] {
  const stdout = execFileSync(
    "./node_modules/.bin/wrangler",
    buildWranglerArgs(sqlText, local),
    {
      encoding: "utf8",
      env: buildWranglerEnv(),
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  return parseD1Json(stdout);
}

export function buildListSql(
  status: ReportStatus | "all",
  limit: number,
): string {
  const where = status === "all" ? "" : ` WHERE status=${sqlLiteral(status)}`;
  return `SELECT id,status,outcome,endpoint,occurrence_count,error_fingerprint,title,fix_commit,duplicate_of,resolved_at,updated_at,created_at FROM andon_reports${where} ORDER BY updated_at DESC LIMIT ${Math.min(500, Math.max(1, Math.trunc(limit)))};`;
}

export function buildReportSql(id: string): string {
  return `SELECT id,title,summary,outcome,tags_json,call_ids_json,workaround_call_ids_json,trace_ids_json,user_intent,expected,workaround,suggested_fix,client_context,endpoint,build_version,mcp_version,services_json,tools_json,overflow_files_json,error_fingerprint,occurrence_count,status,resolution_note,fix_commit,duplicate_of,resolved_at,resolved_version,created_at,updated_at FROM andon_reports WHERE id=${sqlLiteral(assertId(id))};`;
}

export function buildEvidenceSql(id: string): string {
  const literal = sqlLiteral(assertId(id));
  return `SELECT e.call_id,e.endpoint,e.trace_id,e.log_json,e.events_json,e.spans_json,e.overflow_files_json,e.sizes_json,e.stored_bytes,EXISTS(SELECT 1 FROM call_logs l WHERE l.id=e.call_id) AS live_log_exists,EXISTS(SELECT 1 FROM call_payloads p WHERE p.call_id=e.call_id) AS live_payload_exists,hex(e.args_gz) AS args_gz_hex,hex(e.code_gz) AS code_gz_hex,hex(e.result_gz) AS result_gz_hex,hex(e.logs_gz) AS logs_gz_hex,hex(e.error_detail_gz) AS error_detail_gz_hex,hex(e.discovery_gz) AS discovery_gz_hex FROM andon_evidence e WHERE e.andon_id=${literal} ORDER BY json_extract(e.log_json,'$.seq') ASC,e.call_id ASC;`;
}

export function buildRegressionsSql(id: string): string {
  return `SELECT id FROM call_logs WHERE regression_of=${sqlLiteral(assertId(id))} ORDER BY seq DESC LIMIT 200;`;
}

export function buildCloseSql(
  cmd: Extract<AndonCommand, { kind: "close" }>,
  now = Date.now(),
): string {
  if (cmd.status === "resolved" && !cmd.resolvedVersion)
    fail(
      "close --status resolved 必须提供 --resolved-version <worker-version-id>",
    );
  const id = sqlLiteral(assertId(cmd.id));
  const status = sqlLiteral(cmd.status);
  const note =
    cmd.note !== undefined ? sqlLiteral(cmd.note) : "resolution_note";
  const commit =
    cmd.commit !== undefined ? sqlLiteral(cmd.commit) : "fix_commit";
  const duplicateOf =
    cmd.duplicateOf !== undefined ? sqlLiteral(cmd.duplicateOf) : "NULL";
  const resolvedVersion =
    cmd.resolvedVersion !== undefined
      ? sqlLiteral(cmd.resolvedVersion)
      : "NULL";
  return `UPDATE andon_reports SET status=${status},updated_at=${Math.trunc(now)},resolved_at=${Math.trunc(now)},resolved_version=${resolvedVersion},resolution_note=${note},fix_commit=${commit},duplicate_of=${duplicateOf} WHERE id=${id} RETURNING id,status,resolution_note,fix_commit,duplicate_of,resolved_at,resolved_version,updated_at;`;
}

export function buildReopenSql(
  cmd: Extract<AndonCommand, { kind: "reopen" }>,
  now = Date.now(),
): string {
  const id = sqlLiteral(assertId(cmd.id));
  const note =
    cmd.note !== undefined ? sqlLiteral(cmd.note) : "resolution_note";
  return `UPDATE andon_reports SET status='open',updated_at=${Math.trunc(now)},resolved_at=NULL,resolved_version=NULL,resolution_note=${note},duplicate_of=NULL WHERE id=${id} RETURNING id,status,resolution_note,fix_commit,duplicate_of,resolved_at,resolved_version,updated_at;`;
}

function hexToBytes(hex: string | null): Uint8Array | null {
  if (!hex) return null;
  if (!hexPattern.test(hex)) fail("冻结证据 gzip 十六进制数据损坏");
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++)
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function parseJsonArray<T>(raw: string | null | undefined): T[] {
  if (!raw) return [];
  const value = JSON.parse(raw) as unknown;
  return Array.isArray(value) ? (value as T[]) : [];
}

function parseJsonObject(
  raw: string | null | undefined,
): Record<string, unknown> {
  if (!raw) return {};
  const value = JSON.parse(raw) as unknown;
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function nullableString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function nullableNumber(value: unknown): number | null {
  return typeof value === "number" ? value : null;
}

export async function decodeBundle(
  report: ReportRow,
  rows: EvidenceRow[],
  regressionIds: string[],
): Promise<AndonBundle> {
  const evidence: DecodedEvidence[] = [];
  for (const row of rows) {
    const segments: Partial<Record<SegmentField, string>> = {};
    for (const field of segmentFields) {
      const hex = row[`${field}_gz_hex`];
      const bytes = hexToBytes(hex);
      if (bytes) segments[field] = await unpack(bytes);
    }
    evidence.push({
      call_id: row.call_id,
      endpoint: row.endpoint,
      trace_id: row.trace_id,
      call: parseJsonObject(row.log_json),
      events: parseJsonArray(row.events_json),
      spans: parseJsonArray(row.spans_json),
      overflow_files: parseJsonArray<string>(row.overflow_files_json),
      sizes: parseJsonObject(row.sizes_json),
      stored_bytes: row.stored_bytes,
      live_log_exists: Boolean(row.live_log_exists),
      live_payload_exists: Boolean(row.live_payload_exists),
      segments,
    });
  }
  const failures = new Set(parseJsonArray<string>(report.call_ids_json));
  const workarounds = new Set(
    parseJsonArray<string>(report.workaround_call_ids_json),
  );
  const chain = (ids: Set<string>, other: Set<string>): ChainStep[] => {
    const traces = new Set(
      evidence.filter((e) => ids.has(e.call_id)).map((e) => e.trace_id),
    );
    return evidence
      .filter(
        (e) =>
          traces.has(e.trace_id) &&
          (!other.has(e.call_id) || ids.has(e.call_id)),
      )
      .map((e) => ({
        id: e.call_id,
        service: nullableString(e.call.service),
        tool: nullableString(e.call.tool),
        status: nullableString(e.call.status),
        code: nullableString(e.call.error_code),
        stage: nullableString(e.call.failure_stage),
        duration_ms: nullableNumber(e.call.duration_ms),
        write_effect: nullableString(e.call.write_effect),
        delivery_status: nullableString(e.call.delivery_status),
      }));
  };
  const failure = chain(failures, workarounds);
  const workaround = chain(workarounds, failures);
  const difference = (a: ChainStep[], b: ChainStep[]) =>
    a.filter(
      (c) =>
        !b.some(
          (d) =>
            c.tool === d.tool &&
            c.service === d.service &&
            c.status === d.status &&
            c.code === d.code &&
            c.stage === d.stage &&
            c.write_effect === d.write_effect &&
            c.delivery_status === d.delivery_status,
        ),
    );
  return {
    report,
    regression_call_ids: regressionIds,
    evidence,
    failure,
    workaround,
    only_failure: difference(failure, workaround),
    only_workaround: difference(workaround, failure),
  };
}

function formatStep(step: ChainStep): string {
  return `- \`${step.id}\` \`${step.service ?? "?"}.${step.tool ?? "?"}\` status=${step.status ?? "?"} code=${step.code ?? "—"} stage=${step.stage ?? "—"} ${step.duration_ms ?? "?"}ms write=${step.write_effect ?? "—"} delivery=${step.delivery_status ?? "—"}`;
}

export function formatBundleMarkdown(bundle: AndonBundle): string {
  const r = bundle.report;
  const iso = (ms: number | null) =>
    ms === null ? "—" : new Date(ms).toISOString();
  const lines = [
    `> 注意：本取证包来自私有 D1（含业务排障原文），禁止提交入库或对外公开。`,
    "",
    `# Andon ${r.id} · ${r.title}`,
    "",
    `- 状态：\`${r.status}\` | 后果：\`${r.outcome}\` | 入口：\`${r.endpoint}\` | 次数：\`${r.occurrence_count}\``,
    `- 错误指纹：\`${r.error_fingerprint ?? "—"}\` | 构建版本：\`${r.build_version ?? "—"}\` | 协议：\`${r.mcp_version ?? "—"}\``,
    `- 创建：${iso(r.created_at)} | 更新：${iso(r.updated_at)} | 结单：${iso(r.resolved_at)} | 结单版本：\`${r.resolved_version ?? "—"}\``,
    `- 修复提交：\`${r.fix_commit ?? "—"}\` | 重复于：\`${r.duplicate_of ?? "—"}\``,
    `- 结单备注：${r.resolution_note ?? "—"}`,
    `- 摘要：${r.summary}`,
    `- 意图：${r.user_intent ?? "—"}`,
    `- 预期：${r.expected ?? "—"}`,
    `- 绕路：${r.workaround ?? "—"}`,
    `- 建议修复：${r.suggested_fix ?? "—"}`,
    `- 客户端环境：${r.client_context ?? "—"}`,
    `- 结单后疑似回归调用：${bundle.regression_call_ids.length ? bundle.regression_call_ids.map((id) => `\`${id}\``).join(", ") : "无"}`,
    "",
    "## 失败路径 vs 绕路对比",
    "",
    "### 仅失败路径出现",
    ...(bundle.only_failure.length
      ? bundle.only_failure.map(formatStep)
      : ["- 无"]),
    "",
    "### 仅绕路路径出现",
    ...(bundle.only_workaround.length
      ? bundle.only_workaround.map(formatStep)
      : ["- 无"]),
    "",
    "### 完整失败链",
    ...(bundle.failure.length ? bundle.failure.map(formatStep) : ["- 无"]),
    "",
    "### 完整绕路链",
    ...(bundle.workaround.length
      ? bundle.workaround.map(formatStep)
      : ["- 无"]),
    "",
    "## 冻结证据",
    "",
  ];
  for (const item of bundle.evidence) {
    lines.push(
      `### ${item.call_id}（trace \`${item.trace_id}\` · \`${item.endpoint}\`）`,
      `- 活体状态：call_logs=${item.live_log_exists ? "存在" : "已轮转"} | call_payloads=${item.live_payload_exists ? "存在" : "已轮转"} | 冻结字节=${item.stored_bytes}`,
      `- 转存文件：${item.overflow_files.length ? item.overflow_files.join(", ") : "无"}`,
      `- spans：\`${JSON.stringify(item.spans)}\``,
      `- sizes：\`${JSON.stringify(item.sizes)}\``,
      `- events：\`${JSON.stringify(item.events)}\``,
      `- call：\`\`\`json\n${JSON.stringify(item.call, null, 2)}\n\`\`\``,
    );
    for (const field of segmentFields) {
      const text = item.segments[field];
      if (text === undefined) continue;
      lines.push(`#### ${field}`, "```text", text, "```");
    }
    lines.push("");
  }
  return lines.join("\n").trimEnd() + "\n";
}

export async function runAndon(
  cmd: AndonCommand,
  run: D1Runner = runWranglerD1,
  now = Date.now(),
): Promise<{ output: string; exported?: string }> {
  if (cmd.kind === "friction") {
    const { notice, hints } = await friction(run(frictionSql, cmd.local));
    const safe = hints.map(
      ({ signal, call_ids, value, count, endpoint, confidence }) => ({
        signal,
        call_ids,
        value,
        count,
        endpoint,
        confidence,
      }),
    );
    return { output: JSON.stringify({ notice, hints: safe }, null, 2) };
  }
  if (cmd.kind === "list") {
    const rows = run(buildListSql(cmd.status, cmd.limit), cmd.local);
    return { output: JSON.stringify(rows, null, 2) };
  }
  if (cmd.kind === "close") {
    const rows = run(buildCloseSql(cmd, now), cmd.local);
    if (!rows.length) fail(`未找到安灯 ${cmd.id}`);
    return { output: JSON.stringify(rows[0], null, 2) };
  }
  if (cmd.kind === "reopen") {
    const rows = run(buildReopenSql(cmd, now), cmd.local);
    if (!rows.length) fail(`未找到安灯 ${cmd.id}`);
    return { output: JSON.stringify(rows[0], null, 2) };
  }
  const reportRows = run(buildReportSql(cmd.id), cmd.local);
  if (!reportRows.length) fail(`未找到安灯 ${cmd.id}`);
  const evidenceRows = run(buildEvidenceSql(cmd.id), cmd.local);
  const regressionRows = run(buildRegressionsSql(cmd.id), cmd.local);
  const bundle = await decodeBundle(
    reportRows[0] as unknown as ReportRow,
    evidenceRows as unknown as EvidenceRow[],
    regressionRows.map((r) => String(r.id)),
  );
  const markdown = formatBundleMarkdown(bundle);
  if (cmd.exportPath) {
    try {
      writeFileSync(cmd.exportPath, markdown, {
        encoding: "utf8",
        flag: "wx",
        mode: 0o600,
      });
    } catch (err) {
      if (err instanceof Error && "code" in err && err.code === "EEXIST")
        fail("--export 目标文件已存在，拒绝覆盖");
      throw err;
    }
    return { output: markdown, exported: cmd.exportPath };
  }
  return { output: markdown };
}

if (import.meta.main) {
  runAndon(parseArgs(process.argv.slice(2)))
    .then(({ output, exported }) => {
      process.stdout.write(output + (output.endsWith("\n") ? "" : "\n"));
      if (exported) process.stderr.write(`已导出至 ${exported}\n`);
    })
    .catch((err) => {
      process.stderr.write(
        `${err instanceof Error ? err.message : "andon/failed 执行失败"}\n`,
      );
      process.exitCode = 1;
    });
}
