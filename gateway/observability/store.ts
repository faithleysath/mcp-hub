import { sql } from "../../shared/d1";
import { extendOverflowFiles } from "../policy/files";
import { andonId, fingerprint } from "./ids";
import { limits } from "./quota";
import { unpack } from "./gzip";

export class AnchorUnavailable extends Error {}
export class ReportFull extends Error {}
type Scope = { scopeEndpoint: string | null };
type Context = Scope & {
  endpoint: string;
  credential_id: string;
  auth_label: string;
  build_version: string | null;
  mcp_version: string | null;
};
type Report = {
  title: string;
  summary: string;
  outcome: "blocked" | "degraded" | "worked_around" | "suggestion";
  tags?: string[];
  call_ids?: string[];
  workaround_call_ids?: string[];
  trace_ids?: string[];
  user_intent?: string;
  expected?: string;
  workaround?: string;
  suggested_fix?: string;
  client_context?: string;
  service?: string;
  tool?: string;
};
function scope({ scopeEndpoint }: Scope) {
  return scopeEndpoint === null ? sql`1` : sql`endpoint=${scopeEndpoint}`;
}
const array = (items?: string[]) => JSON.stringify([...new Set(items ?? [])]);
export async function createReport(
  db: D1Database,
  ctx: Context,
  input: Report,
  now = Date.now(),
) {
  if (ctx.scopeEndpoint !== null && ctx.endpoint !== ctx.scopeEndpoint)
    throw Error("Invalid endpoint");
  const id =
    await sql`SELECT value FROM json_each(${array(Array.from({ length: 4 }, () => andonId(now)))}) WHERE value NOT IN (SELECT id FROM andon_reports) LIMIT 1`
      .prepare(db)
      .first<string>("value");
  if (!id) throw Error("Report ID unavailable");
  const calls = array(input.call_ids),
    workaround = array(input.workaround_call_ids),
    traces = array(input.trace_ids);
  const anchors = [
    ...new Set([
      ...(input.call_ids ?? []),
      ...(input.workaround_call_ids ?? []),
    ]),
  ];
  if (
    anchors.length > 32 ||
    (input.call_ids?.length ?? 0) > 16 ||
    (input.workaround_call_ids?.length ?? 0) > 16
  )
    throw Error("Too many anchors");
  const guard = scope(ctx);
  const chosen = sql`SELECT trace_id FROM call_logs WHERE ${guard} AND id IN (SELECT value FROM json_each(${array(anchors)})) UNION SELECT value FROM json_each(${traces})`;
  const tree = sql`SELECT * FROM call_logs WHERE ${guard} AND trace_id IN (${chosen})`;
  const verified = sql`(SELECT count(DISTINCT id) FROM call_logs WHERE ${guard} AND id IN (SELECT value FROM json_each(${array(anchors)})))=${anchors.length} AND NOT EXISTS (SELECT value FROM json_each(${traces}) EXCEPT SELECT trace_id FROM call_logs WHERE ${guard})`;
  const key = await fingerprint(
    [...new Set(input.call_ids)].sort(),
    [...new Set(input.trace_ids)].sort(),
    [...new Set(input.workaround_call_ids)].sort(),
    anchors.length || input.trace_ids?.length
      ? null
      : [input.service, input.tool, input.title, input.summary],
  );
  const recent = sql`endpoint=${ctx.endpoint} AND dedupe_key=${key} AND created_at>${now - 300000} AND created_at<=${now}`;
  const fresh = sql`NOT EXISTS(SELECT 1 FROM andon_reports WHERE ${recent}) AND ${verified}`;
  await db.batch([
    sql`UPDATE andon_reports SET occurrence_count=occurrence_count+1,updated_at=${now} WHERE ${recent}`.prepare(
      db,
    ),
    sql`DELETE FROM andon_reports WHERE id=(SELECT id FROM andon_reports WHERE resolved_at IS NOT NULL ORDER BY resolved_at,created_at LIMIT 1) AND (SELECT report_rows FROM obs_quota WHERE id=1)>=${limits.reports} AND ${fresh}`.prepare(
      db,
    ),
    sql`WITH tree AS (${tree}) INSERT INTO andon_reports(id,title,summary,outcome,tags_json,call_ids_json,workaround_call_ids_json,trace_ids_json,user_intent,expected,workaround,suggested_fix,client_context,endpoint,credential_id,auth_label,build_version,mcp_version,services_json,tools_json,overflow_files_json,error_fingerprint,dedupe_key,created_at,updated_at)
 SELECT ${id},${input.title},${input.summary},${input.outcome},${array(input.tags)},${calls},${workaround},
 (SELECT json_group_array(DISTINCT trace_id) FROM tree),${input.user_intent ?? null},${input.expected ?? null},${input.workaround ?? null},${input.suggested_fix ?? null},${input.client_context ?? null},${ctx.endpoint},${ctx.credential_id},${ctx.auth_label},${ctx.build_version},${ctx.mcp_version},
 (SELECT json_group_array(value) FROM (SELECT service AS value FROM tree UNION SELECT ${input.service ?? null}) WHERE value IS NOT NULL),
 (SELECT json_group_array(value) FROM (SELECT tool AS value FROM tree UNION SELECT ${input.tool ?? null}) WHERE value IS NOT NULL),
 (SELECT json_group_array(DISTINCT j.value) FROM tree l JOIN call_payloads p ON l.id=p.call_id,json_each(p.overflow_files_json) j),
 (SELECT error_fingerprint FROM tree WHERE error_fingerprint IS NOT NULL ORDER BY id IN (SELECT value FROM json_each(${calls})) DESC,seq DESC LIMIT 1),${key},${now},${now} WHERE ${fresh} AND (SELECT report_rows FROM obs_quota WHERE id=1)<${limits.reports}`.prepare(
      db,
    ),
    sql`WITH tree AS (${tree}), snapshot AS (
 SELECT l.id,l.endpoint,l.trace_id,json_object('id',l.id,'trace_id',l.trace_id,'parent_id',l.parent_id,'service',l.service,'tool',l.tool,'endpoint',l.endpoint,'auth_kind',l.auth_kind,'credential_id',l.credential_id,'auth_label',l.auth_label,'status',l.status,'http_status',l.http_status,'error_code',l.error_code,'error_message',l.error_message,'cache_status',l.cache_status,'duration_ms',l.duration_ms,'req_bytes',l.req_bytes,'res_bytes',l.res_bytes,'args_preview',l.args_preview,'meta_json',l.meta_json,'created_at',l.created_at,'seq',l.seq,'entry_mode',l.entry_mode,'mcp_version',l.mcp_version,'build_version',l.build_version,'upstream_hash',l.upstream_hash,'worker_colo',l.worker_colo,'isolate_cold_start',l.isolate_cold_start,'failure_stage',l.failure_stage,'upstream_status',l.upstream_status,'upstream_code',l.upstream_code,'error_fingerprint',l.error_fingerprint,'overflow_state',l.overflow_state,'execution_status',l.execution_status,'delivery_status',l.delivery_status,'write_effect',l.write_effect,'flags',l.flags,'has_payload',l.has_payload,'regression_of',l.regression_of,'d1_rows_read',l.d1_rows_read,'d1_rows_written',l.d1_rows_written) AS log_json,
 (SELECT json_group_array(json_object('id',id,'trace_id',trace_id,'call_id',call_id,'provider',provider,'model_or_op',model_or_op,'units',units,'unit_type',unit_type,'estimated_usd',estimated_usd,'status',status,'provider_request_id',provider_request_id,'meta_json',meta_json,'created_at',created_at,'duration_ms',duration_ms)) FROM usage_events WHERE call_id=l.id) AS events_json FROM tree l)
 INSERT INTO andon_evidence SELECT ${id},s.id,s.endpoint,s.trace_id,s.log_json,s.events_json,p.args_gz,p.code_gz,p.result_gz,p.logs_gz,p.error_detail_gz,p.discovery_gz,p.spans_json,p.overflow_files_json,p.sizes_json,coalesce(p.stored_bytes,0)+length(CAST(s.log_json AS BLOB))+length(CAST(s.events_json AS BLOB)) FROM snapshot s LEFT JOIN call_payloads p ON p.call_id=s.id WHERE EXISTS(SELECT 1 FROM andon_reports WHERE id=${id} AND ${recent} AND occurrence_count=1)`.prepare(
      db,
    ),
    extendOverflowFiles(db, id, now),
  ]);
  const report = await sql`SELECT * FROM andon_reports WHERE ${recent}`
    .prepare(db)
    .first();
  if (!report) {
    if (await sql`SELECT ${verified} AS ok`.prepare(db).first<number>("ok"))
      throw new ReportFull();
    throw new AnchorUnavailable("Anchor unavailable");
  }
  return report;
}

export function updateReport(
  db: D1Database,
  id: string,
  patch: {
    status: "open" | "investigating" | "resolved" | "closed" | "duplicate";
    resolution_note?: string | undefined;
    fix_commit?: string | undefined;
    duplicate_of?: string | undefined;
  },
  version: string | null,
  now = Date.now(),
) {
  const done = ["resolved", "closed", "duplicate"].includes(patch.status);
  return sql`UPDATE andon_reports SET status=${patch.status},updated_at=${now},resolved_at=${done ? now : null},resolved_version=${done ? version : null},resolution_note=coalesce(${patch.resolution_note ?? null},resolution_note),fix_commit=coalesce(${patch.fix_commit ?? null},fix_commit),duplicate_of=${patch.duplicate_of ?? null} WHERE id=${id} RETURNING *`
    .prepare(db)
    .first();
}
export async function listReports(
  db: D1Database,
  ctx: Scope,
  openFingerprint?: string,
  limit = 500,
  offset = 0,
  status?: string,
) {
  const state =
    !status || status === "all"
      ? sql``
      : status === "active"
        ? sql`AND status IN ('open','investigating')`
        : sql`AND status=${status}`;
  const filter = openFingerprint
    ? sql`AND error_fingerprint=${openFingerprint} AND resolved_at IS NULL`
    : sql``;
  return (
    await sql`SELECT * FROM andon_reports WHERE ${scope(ctx)} ${filter} ${state} ORDER BY updated_at DESC,id DESC LIMIT ${limit} OFFSET ${offset}`
      .prepare(db)
      .all()
  ).results;
}
function visibleRegression(ctx: Scope, ref: ReturnType<typeof sql>) {
  return ctx.scopeEndpoint === null
    ? ref
    : sql`(SELECT id FROM andon_reports WHERE ${scope(ctx)} AND id=${ref})`;
}
function callColumns(ctx: Scope) {
  if (ctx.scopeEndpoint === null) return sql`l.*`;
  return sql`l.id,l.trace_id,l.parent_id,l.service,l.tool,l.endpoint,l.auth_kind,l.credential_id,l.auth_label,
    l.status,l.http_status,l.error_code,l.error_message,l.cache_status,l.duration_ms,l.req_bytes,l.res_bytes,
    l.args_preview,l.meta_json,l.created_at,l.seq,l.entry_mode,l.mcp_version,l.build_version,l.upstream_hash,
    l.worker_colo,l.isolate_cold_start,l.failure_stage,l.upstream_status,l.upstream_code,l.error_fingerprint,
    l.overflow_state,l.execution_status,l.delivery_status,l.write_effect,l.flags,l.has_payload,
    ${visibleRegression(ctx, sql`l.regression_of`)} AS regression_of,l.d1_rows_read,l.d1_rows_written`;
}
export async function callDetails(db: D1Database, ctx: Scope, id: string) {
  return sql`SELECT ${callColumns(ctx)},p.spans_json,p.overflow_files_json,p.sizes_json,(SELECT count(*) FROM call_logs WHERE ${scope(ctx)} AND error_fingerprint=l.error_fingerprint AND created_at>=${Date.now() - 86400000}) AS occurrences_24h FROM call_logs l LEFT JOIN call_payloads p ON p.call_id=l.id WHERE ${scope(ctx)} AND l.id=${id}`
    .prepare(db)
    .first();
}
export async function listCalls(
  db: D1Database,
  ctx: Scope,
  query: {
    id?: string;
    service?: string | undefined;
    status?: string | undefined;
    trace_id?: string | undefined;
    before?: number | undefined;
    error_fingerprint?: string | undefined;
    limit?: number | undefined;
  } = {},
  probe = false,
) {
  const filter = sql`${query.id ? sql`AND id=${query.id}` : sql``} ${query.trace_id ? sql`AND trace_id=${query.trace_id}` : sql``} ${query.error_fingerprint ? sql`AND error_fingerprint=${query.error_fingerprint}` : sql``}`;
  const failed =
    query.status === "failed"
      ? sql`AND (status!='ok' OR delivery_status='failed')`
      : sql``;
  const service = query.service ? sql`AND service=${query.service}` : sql``;
  return (
    await sql`SELECT ${callColumns(ctx)},p.overflow_files_json FROM call_logs l LEFT JOIN call_payloads p ON p.call_id=l.id WHERE ${scope(ctx)} ${filter} ${failed} ${service} AND l.seq<${query.before ?? Number.MAX_SAFE_INTEGER} ORDER BY l.seq DESC LIMIT ${Math.min(100, Math.max(1, query.limit ?? 20)) + Number(probe)}`
      .prepare(db)
      .all()
  ).results;
}
export async function traceCalls(db: D1Database, trace: string) {
  const rows =
    await sql`SELECT id AS call_id,parent_id,service,tool,status,duration_ms,error_code,created_at,has_payload FROM call_logs WHERE trace_id=${trace} ORDER BY created_at,seq`
      .prepare(db)
      .all();
  return rows.results.map((row) => ({
    ...row,
    has_payload: !!row.has_payload,
  }));
}
export async function readReport(db: D1Database, ctx: Scope, id: string) {
  const report =
    await sql`SELECT * FROM andon_reports WHERE ${scope(ctx)} AND id=${id}`
      .prepare(db)
      .first();
  if (!report) return null;
  if (ctx.scopeEndpoint !== null) delete report.duplicate_of;
  const regressions = (
    await sql`SELECT id FROM call_logs WHERE ${scope(ctx)} AND regression_of=${id} ORDER BY seq DESC`
      .prepare(db)
      .all<{ id: string }>()
  ).results.map((r) => r.id);
  const log =
    ctx.scopeEndpoint === null
      ? sql`log_json`
      : sql`json_set(log_json,'$.regression_of',${visibleRegression(ctx, sql`json_extract(e.log_json,'$.regression_of')`)})`;
  const rows = (
    await sql`SELECT ${log} AS log_json,events_json,spans_json,overflow_files_json,sizes_json FROM andon_evidence e WHERE ${scope(ctx)} AND andon_id=${id}`
      .prepare(db)
      .all<Record<string, string>>()
  ).results;
  const evidence = rows.map((row) => ({
    call: JSON.parse(row.log_json!) as Record<string, unknown>,
    events: JSON.parse(row.events_json!),
    spans: JSON.parse(row.spans_json ?? "[]"),
    overflow: JSON.parse(row.overflow_files_json ?? "[]"),
    sizes: JSON.parse(row.sizes_json ?? "{}"),
  }));
  const failures = new Set<string>(JSON.parse(String(report.call_ids_json)));
  const workarounds = new Set<string>(
    JSON.parse(String(report.workaround_call_ids_json)),
  );
  function chain(ids: Set<string>, other: Set<string>) {
    const traces = new Set(
      evidence
        .filter((e) => ids.has(String(e.call.id)))
        .map((e) => e.call.trace_id),
    );
    return evidence
      .filter(
        ({ call }) =>
          traces.has(call.trace_id) &&
          (!other.has(String(call.id)) || ids.has(String(call.id))),
      )
      .map(({ call: c }) => ({
        id: c.id,
        service: c.service,
        tool: c.tool,
        status: c.status,
        code: c.error_code,
        stage: c.failure_stage,
        duration_ms: c.duration_ms,
        write_effect: c.write_effect,
        delivery_status: c.delivery_status,
      }));
  }
  const failure = chain(failures, workarounds),
    workaround = chain(workarounds, failures);
  const difference = (a: typeof failure, b: typeof failure) =>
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
    regressions,
    evidence,
    failure,
    workaround,
    only_failure: difference(failure, workaround),
    only_workaround: difference(workaround, failure),
  };
}
export async function readSegment(
  db: D1Database,
  ctx: Scope,
  query: {
    call_id: string;
    andon_id?: string | undefined;
    field: "args" | "code" | "result" | "logs" | "error_detail" | "discovery";
    offset?: number | undefined;
    limit?: number | undefined;
  },
) {
  const field = sql.identifier(query.field + "_gz");
  const source = query.andon_id
    ? sql`andon_evidence WHERE ${scope(ctx)} AND andon_id=${query.andon_id}`
    : sql`call_payloads JOIN call_logs ON call_id=id WHERE ${scope(ctx)}`;
  const data =
    await sql`SELECT ${field} AS data,sizes_json FROM ${source} AND call_id=${query.call_id}`
      .prepare(db)
      .first<{ data: ArrayBuffer | number[]; sizes_json: string }>();
  if (!data?.data) return null;
  const chars = Array.from(await unpack(data.data)),
    offset = Math.max(0, query.offset ?? 0),
    end = offset + Math.max(1, Math.min(32768, query.limit ?? 8000));
  return {
    excerpt: !!JSON.parse(data.sizes_json ?? "{}")[query.field]?.excerpt,
    text: chars.slice(offset, end).join(""),
    next_offset: end < chars.length ? end : null,
    total: chars.length,
  };
}
