import { z } from "zod";
import {
  callSections,
  inspectArgs,
  reportArgs,
} from "../../shared/platform-tools";
import { MetaError } from "../codemode/errors";
import { flags } from "./telemetry";
import { redact } from "./redact";
import {
  AnchorUnavailable,
  ReportFull,
  callDetails,
  createReport,
  listCalls,
  listReports,
  readReport,
  readSegment,
  traceCalls,
} from "./store";

type Row = Record<string, unknown>;
function reportSummary(r: Row) {
  const {
    id: andon_id,
    title,
    status,
    outcome,
    occurrence_count,
    updated_at,
  } = r;
  return { andon_id, title, status, outcome, occurrence_count, updated_at };
}
function ownerReport(r: Row) {
  return {
    ...reportSummary(r),
    summary: r.summary,
    created_at: r.created_at,
    resolved_at: r.resolved_at,
    endpoint: r.endpoint,
    services: JSON.parse(String(r.services_json)),
    tools: JSON.parse(String(r.tools_json)),
  };
}
function stripInternal(key: string, value: unknown): unknown {
  if (key === "credential_id" || key === "dedupe_key") return undefined;
  if (key === "meta_json" && typeof value === "string")
    return JSON.stringify(JSON.parse(value, stripInternal));
  return value;
}
export function publicRow(row: Row) {
  const { credential_id, dedupe_key, ...visible } = row;
  return visible;
}
function summary(r: Row) {
  const {
    id: call_id,
    trace_id,
    seq,
    endpoint,
    service,
    tool,
    status,
    duration_ms,
    created_at,
    error_code,
    error_fingerprint,
    regression_of,
  } = r;
  return {
    client_label: r.auth_label,
    parent_id: r.parent_id,
    entry_mode: r.entry_mode,
    auth_kind: r.auth_kind,
    error_message: r.error_message,
    CF_VERSION: r.build_version,
    worker_colo: r.worker_colo,
    isolate_cold_start: !!r.isolate_cold_start,
    approved_hash: r.upstream_hash,
    d1_rows_read: r.d1_rows_read,
    d1_rows_written: r.d1_rows_written,
    failure_stage: r.failure_stage,
    http_status: r.http_status,
    cache_status: r.cache_status,
    req_bytes: r.req_bytes,
    res_bytes: r.res_bytes,
    upstream_status: r.upstream_status,
    upstream_code: r.upstream_code,
    has_payload: !!r.has_payload,
    overflow_state: r.overflow_state,
    overflow_file_ids: JSON.parse(String(r.overflow_files_json ?? "[]")),
    mcp_version: r.mcp_version ?? null,
    call_id,
    trace_id,
    seq,
    endpoint,
    service,
    tool,
    status,
    duration_ms,
    created_at,
    error_code,
    error_fingerprint,
    regression_of,
    execution_status: r.execution_status ?? "unknown",
    delivery_status: r.delivery_status ?? "unknown",
    write_effect: r.write_effect ?? "unknown",
    flags: signalNames(r),
  };
}
function signalNames(r: Row) {
  return Object.entries(flags)
    .filter(([, bit]) => Number(r.flags) & bit)
    .map(([name]) => name);
}
function missing(message: string): never {
  throw new MetaError(message, undefined, "NOT_FOUND");
}
function invalid(message: string): never {
  throw new MetaError(message, undefined, "INVALID_ARGUMENTS");
}
function callSummary(r: Row) {
  return {
    call_id: r.id,
    trace_id: r.trace_id,
    parent_id: r.parent_id,
    service: r.service,
    tool: r.tool,
    status: r.status,
    duration_ms: r.duration_ms,
    seq: r.seq,
    created_at: r.created_at,
    error_code: r.error_code,
    execution_status: r.execution_status ?? "unknown",
    delivery_status: r.delivery_status ?? "unknown",
    write_effect: r.write_effect ?? "unknown",
  };
}

async function inspect(
  db: D1Database,
  ctx: { scopeEndpoint: string | null },
  args: unknown,
) {
  const parsed = inspectArgs.safeParse(args);
  if (!parsed.success) invalid("请核对查询参数与分段名称");
  const q = parsed.data;
  if (q.call_id && (q.trace_id || q.before !== undefined))
    invalid("call_id 不能与 trace_id 或 before 同传");
  if (q.offset !== undefined && !q.section)
    invalid("offset 仅配合 section 使用");
  if (q.section) {
    if (!q.call_id) invalid("读取原文需要调用编号");
    const segment = await readSegment(db, ctx, {
      ...q,
      call_id: q.call_id,
      field: q.section,
    });
    if (!segment) missing("未找到该原文分段，请核对调用编号与分段名");
    return { segment };
  }
  if (!q.call_id) {
    const limit = Math.min(q.limit ?? 20, 100);
    const rows = await listCalls(db, ctx, q, true);
    return {
      calls: rows.slice(0, limit).map(callSummary),
      next_before: rows.length > limit ? rows[limit - 1]!.seq : null,
    };
  }
  const row = await callDetails(db, ctx, q.call_id);
  if (!row) missing("未找到调用，请核对编号和入口");
  const sizes = JSON.parse(String(row.sizes_json ?? "{}"));
  return {
    call: {
      ...callSummary(row),
      endpoint: row.endpoint,
      flags: signalNames(row),
      failure_stage: row.failure_stage,
      upstream_status: row.upstream_status,
      upstream_code: row.upstream_code,
      overflow_file_ids: JSON.parse(String(row.overflow_files_json ?? "[]")),
      sections: callSections.filter((key) => Object.hasOwn(sizes, key)),
    },
  };
}

const ownerSections = [...callSections, "discovery"] as const;
function sections(sizes: object) {
  return ownerSections.filter((key) => Object.hasOwn(sizes, key));
}
const ownerId = z.string().min(1).optional();
const ownerArgs = z.strictObject({
  resource: z.enum(["calls", "andon"]),
  call_id: ownerId,
  trace_id: ownerId,
  andon_id: ownerId,
  error_fingerprint: ownerId,
  section: z.enum(ownerSections).optional(),
  service: ownerId,
  status: z
    .enum([
      "failed",
      "all",
      "active",
      "open",
      "investigating",
      "resolved",
      "closed",
      "duplicate",
    ])
    .optional(),
  before: z.int().positive().optional(),
  offset: z.int().nonnegative().optional(),
  limit: z.int().min(1).max(32768).optional(),
});
export async function ownerInspect(db: D1Database, args: unknown) {
  const ctx = { scopeEndpoint: null };
  const parsed = ownerArgs.safeParse(args);
  if (!parsed.success) invalid("请核对查询参数与分段名称");
  const q = parsed.data;
  if (
    q.status &&
    (q.andon_id ||
      q.call_id ||
      (q.resource === "calls") !== (q.status === "failed"))
  )
    invalid("请核对列表状态");
  if (q.service && (q.resource !== "calls" || q.call_id))
    invalid("仅调用列表支持 service");
  if (
    q.resource === "andon" &&
    (q.before || q.trace_id || q.error_fingerprint || (q.call_id && !q.section))
  )
    invalid("安灯不支持调用列表筛选条件，按编号查看详情用 andon_id");
  if (q.resource === "andon" && !q.andon_id) {
    if (q.section)
      invalid("安灯列表仅支持 limit 和 offset，按编号查看详情用 andon_id");
    const limit = Math.min(q.limit ?? 100, 100),
      offset = q.offset ?? 0;
    const rows = await listReports(
      db,
      ctx,
      undefined,
      limit + 1,
      offset,
      q.status,
    );
    return {
      reports: rows.slice(0, limit).map(ownerReport),
      has_more: rows.length > limit,
      next_offset: rows.length > limit ? offset + limit : null,
    };
  }
  if (q.section) {
    if (!q.call_id) invalid("读取原文需要调用编号");
    const segment = await readSegment(db, ctx, {
      ...q,
      call_id: q.call_id,
      field: q.section,
    });
    if (!segment) missing("未找到该原文分段，请核对调用编号与分段名");
    return { segment };
  }
  if (q.andon_id) {
    const bundle = await readReport(db, ctx, q.andon_id);
    if (!bundle) missing("未找到安灯，请核对编号和入口");
    const r = publicRow(bundle.report);
    const ids = (items: typeof bundle.failure) => items.map((c) => c.id);
    return {
      andon: {
        ...ownerReport(r),
        tags: JSON.parse(String(r.tags_json)),
        call_ids: JSON.parse(String(r.call_ids_json)),
        workaround_call_ids: JSON.parse(String(r.workaround_call_ids_json)),
        trace_ids: JSON.parse(String(r.trace_ids_json)),
        user_intent: r.user_intent,
        expected: r.expected,
        workaround_text: r.workaround,
        suggested_fix: r.suggested_fix,
        client_context: r.client_context,
        auth_label: r.auth_label,
        build_version: r.build_version,
        mcp_version: r.mcp_version,
        error_fingerprint: r.error_fingerprint,
        resolution_note: r.resolution_note,
        fix_commit: r.fix_commit,
        duplicate_of: r.duplicate_of,
        resolved_version: r.resolved_version,
        regression_call_ids: bundle.regressions,
        overflow_file_ids: JSON.parse(
          String(bundle.report.overflow_files_json),
        ),
        report_json: JSON.stringify(r),
        evidence: bundle.evidence.map(
          ({ call, events, spans, overflow, sizes }) => ({
            call: { ...summary(call), overflow_file_ids: overflow },
            sections: sections(sizes),
            overflow_file_ids: overflow,
            log_json: JSON.stringify(call, stripInternal),
            events_json: JSON.stringify(events, stripInternal),
            spans,
            sizes_json: JSON.stringify(sizes),
          }),
        ),
        failure: ids(bundle.failure),
        workaround: ids(bundle.workaround),
        only_failure: ids(bundle.only_failure),
        only_workaround: ids(bundle.only_workaround),
      },
    };
  }

  if (q.call_id) {
    const row = await callDetails(db, ctx, q.call_id);
    if (!row) missing("未找到调用，请核对编号和入口");
    const { spans_json, overflow_files_json, ...metadata } = row;
    const meta = JSON.parse(String(row.meta_json ?? "{}"));
    const sizes = JSON.parse(String(row.sizes_json ?? "{}"));
    const available = sections(sizes);
    const discovery =
      available.includes("discovery") &&
      (await readSegment(db, ctx, {
        call_id: q.call_id,
        field: "discovery",
        limit: 32768,
      }));
    return {
      call: {
        ...summary(row),
        sections: available,
        trace_calls: row.trace_id
          ? await traceCalls(db, String(row.trace_id))
          : [],
        occurrences_24h: row.occurrences_24h,
        spans: JSON.parse(String(spans_json ?? "[]")),
        metadata_json: JSON.stringify(metadata, stripInternal),
        discovery:
          discovery &&
          discovery.next_offset === null &&
          !sizes.discovery?.excerpt
            ? JSON.parse(discovery.text, stripInternal)
            : undefined,
        client_id:
          typeof meta?.client_id === "string" ? meta.client_id : undefined,
        user_agent:
          typeof meta?.user_agent === "string" ? meta.user_agent : undefined,
      },
    };
  }
  const limit = Math.min(q.limit ?? 20, 100);
  const rows = await listCalls(db, ctx, q, true);
  return {
    calls: rows.slice(0, limit).map(summary),
    next_before: rows.length > limit ? rows[limit - 1]!.seq : null,
  };
}
export async function executePlatformTool(
  db: D1Database,
  ctx: Parameters<typeof createReport>[1],
  name: string,
  args: unknown,
  issued: ReadonlySet<string>,
) {
  if (name === "inspect_calls") return inspect(db, ctx, args);
  const parsed = reportArgs.safeParse(args);
  if (name !== "report_andon" || !parsed.success)
    invalid("请核对标题、后果、摘要与关联编号");
  const input = JSON.parse(
    JSON.stringify(parsed.data, (_, v) =>
      typeof v === "string" ? redact(v, issued) : v,
    ),
  );
  const report = await createReport(db, ctx, input).catch((err) => {
    if (err instanceof AnchorUnavailable)
      invalid("关联编号无效或跨入口，可省略 call_ids 或在 /mcp 关联");
    if (err instanceof ReportFull)
      invalid("未结安灯已满，请先关闭已处理的记录");
    throw err;
  });
  const matches = report.error_fingerprint
    ? await listReports(db, ctx, String(report.error_fingerprint))
    : [];
  return {
    ...reportSummary(report),
    error_fingerprint: report.error_fingerprint,
    open_matches: matches.filter((r) => r.id !== report.id).map(reportSummary),
  };
}
