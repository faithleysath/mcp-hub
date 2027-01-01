import { sql } from "../shared/d1";
import type { ToolResponse } from "./codemode/images";
import { failureCode } from "../shared/failure";
export function preview(args: unknown) {
  const safe: Record<string, unknown> = {};
  if (args && typeof args === "object")
    for (const [key, value] of Object.entries(args)) {
      if (
        /^(limit|offset|max_chars|ttl_sec|size_bytes|link_ttl_sec)$/.test(
          key,
        ) &&
        Number.isSafeInteger(value)
      )
        safe[key] = value;
      if (
        /^(book_id|chapter_id|item_id)$/.test(key) &&
        typeof value === "string" &&
        /^[0-9]{1,20}$/.test(value)
      )
        safe[key] = value;
    }
  return JSON.stringify(safe);
}
import type { Env } from "./env";
import { callId, fingerprint } from "./observability/ids";
import { Telemetry, flags, deliveries } from "./observability/telemetry";
import { payload } from "./observability/payload";
import { rotate } from "./observability/quota";
export function clientText(value: unknown, limit: number) {
  if (typeof value !== "string") return;
  const text = value
    .replace(/[\p{Cc}\p{Cf}]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
  if (
    !text ||
    /mcp_(?:oat|ort|oac)_[\w-]{43}|\b(?:bearer|basic)\s+[a-z0-9._~+/-]{16,}|(?:authorization|cookie|token|secret|api[-_]?key)\s*[:=]/i.test(
      text,
    )
  )
    return;
  return Array.from(text).slice(0, limit).join("").trimEnd();
}
let cold = true;
export function recorder(
  env: Env,
  ctx: ExecutionContext,
  endpoint: string,
  trace: string,
  colo?: string,
) {
  const db = env.DB,
    build = env.CF_VERSION?.id ?? null,
    issued = new Set<string>(),
    started = Date.now(),
    first = cold;
  cold = false;
  const rows = new Map<string, () => Promise<D1PreparedStatement[]>>();
  let pending = Promise.resolve(),
    count = 0;
  // A script can inspect or pin completed children before its parent returns.
  function flush(ids?: string[]) {
    const work: Array<() => Promise<D1PreparedStatement[]>> = [];
    for (const id of ids ?? rows.keys()) {
      const row = rows.get(id);
      if (row) {
        work.push(row);
        rows.delete(id);
      }
    }
    pending = pending.then(async () => {
      for (let i = 0; i < work.length; i += 4) {
        const batch = await Promise.allSettled(
          work.slice(i, i + 4).map((fn) => fn()),
        );
        for (const item of batch)
          if (item.status === "rejected")
            console.error("Call log preparation failed");
        const ready = batch.flatMap((v) =>
          v.status === "fulfilled" ? v.value : [],
        );
        if (ready.length)
          await db
            .batch(ready)
            .catch(() => console.error("Call log batch failed"));
      }
    });
    return pending;
  }
  function begin(
    service: string,
    tool: string,
    args: unknown,
    auth: {
      id: string;
      kind: string;
      label: string;
      clientId?: string;
      userAgent?: string | undefined;
    },
    parent: string | null = null,
    version?: string,
    id = callId(),
  ) {
    const t = new Telemetry(issued, parent ? Date.now() : started),
      time = t.started;
    if (auth.clientId) t.details.client_id = auth.clientId;
    if (auth.userAgent) t.details.user_agent = auth.userAgent;
    let committed = false;
    return {
      call_id: id,
      trace_id: trace,
      telemetry: t,
      service,
      tool,
      label: clientText(auth.label, 64) ?? "—",
      receipt() {
        return { call_id: id, trace_id: trace, duration_ms: Date.now() - time };
      },
      args,
      version,
      commit(
        res: Response,
        req: number,
        size: number,
        code?: unknown,
        failed?: boolean,
        result?: unknown,
        detail?: unknown,
      ) {
        if (committed) return;
        committed = true;
        const { tool, service, args, version } = this;
        const probe = t.details.probe === true && res.status === 405;
        const error = code !== undefined || failed || (!probe && !res.ok);
        const reason = error ? failureCode(code ?? res.status) : null;
        const status =
          reason === "TIMEOUT"
            ? "timeout"
            : reason === "BUSY"
              ? "busy"
              : failed
                ? "tool_error"
                : error
                  ? "error"
                  : "ok";
        const cache = res.headers.get("X-MCP-Cache");
        const label = this.label;
        const duration = Date.now() - time;
        t.span("request", time);
        count++;
        rows.set(id, async () => {
          const failed = !!error || t.deliveryFailed;
          const stage = failed
            ? t.deliveryFailed
              ? "delivery"
              : t.stage
            : null;
          const fp = failed
            ? await fingerprint(
                service,
                tool,
                stage,
                reason,
                t.status,
                t.code,
                ...(t.details.failed_child ? [t.details.failed_child] : []),
              )
            : null;
          const outcome = t.outcome(!!error);
          if (duration >= 108000 || (!parent && count >= 30))
            t.flags |= flags.limit;
          const mode = parent
            ? "sandbox"
            : endpoint === "/mcp"
              ? "root"
              : t.upstreamHash
                ? "external"
                : "direct";
          const stmt =
            sql`INSERT INTO call_logs(id,trace_id,parent_id,service,tool,endpoint,auth_kind,credential_id,auth_label,status,http_status,error_code,error_message,cache_status,duration_ms,req_bytes,res_bytes,args_preview,created_at,entry_mode,mcp_version,build_version,upstream_hash,worker_colo,isolate_cold_start,failure_stage,upstream_status,upstream_code,error_fingerprint,overflow_state,execution_status,delivery_status,write_effect,flags,regression_of,d1_rows_read,d1_rows_written,meta_json)
 VALUES(${id},${trace},${parent},${service},${tool},${endpoint},${auth.kind},${auth.id},${label},${status},${res.status},${reason},${reason?.toLowerCase().replaceAll("_", " ") ?? null},${cache === "hit" || cache === "miss" ? cache : "bypass"},${duration},${req},${size},${preview(args)},${time},${mode},${version ?? null},${build},${t.upstreamHash ?? null},${colo ?? null},${Number(first && !parent)},${stage},${t.status ?? null},${t.code ?? null},${fp},${t.overflow.length ? "saved" : "none"},${outcome.execution_status},${outcome.delivery_status},${outcome.write_effect},
 ${t.flags} | CASE WHEN ${Number(probe)} THEN 0 ELSE coalesce((SELECT CASE WHEN status!='ok' OR delivery_status='failed' THEN ${flags.retry} ELSE 0 END FROM call_logs WHERE credential_id=${auth.id} AND service=${service} AND tool=${tool} AND endpoint=${endpoint} AND created_at BETWEEN ${time - 30000} AND ${time} AND json_extract(meta_json,'$.probe') IS NOT 1 ORDER BY created_at DESC,seq DESC LIMIT 1),0) END,
 (SELECT r.id FROM andon_reports r WHERE r.error_fingerprint=${fp} AND r.status='resolved'
 AND r.resolved_version<>${build} AND r.resolved_at<${time}
 AND ((r.endpoint<>'/mcp' AND r.endpoint=${endpoint}) OR (r.endpoint='/mcp' AND ${endpoint}=(
   SELECT e.endpoint FROM andon_evidence e WHERE e.andon_id=r.id
   AND json_extract(e.log_json,'$.error_fingerprint')=r.error_fingerprint
   ORDER BY e.call_id IN (SELECT value FROM json_each(r.call_ids_json)) DESC,
            json_extract(e.log_json,'$.seq') DESC LIMIT 1
 ))) ORDER BY r.resolved_at DESC LIMIT 1),${t.read},${t.written},${JSON.stringify(t.details)})`.prepare(
              db,
            );
          if (["inspect_calls", "report_andon"].includes(tool)) return [stmt];
          try {
            return [
              stmt,
              await payload(
                db,
                id,
                t,
                args,
                result,
                detail,
                time,
                tool === "run_code" && service === "hub",
              ),
            ];
          } catch {
            console.error("Payload preparation failed");
            return [stmt];
          }
        });
        if (!parent)
          ctx.waitUntil(
            flush()
              .finally(() => rotate(db))
              .catch(() => console.error("Call log flush failed")),
          );
      },
    };
  }
  async function annotate(
    res: ToolResponse,
    call?: ReturnType<typeof begin>,
    bytes = 0,
  ) {
    let committed = false;
    try {
      if (call && res.inlineError?.noWrite) call.telemetry.noWrite = true;
      if (!res.body) {
        const sc = res.inline?.structuredContent;
        const size = res.inline
          ? new TextEncoder().encode(JSON.stringify(sc)).length +
            res.inline.images.reduce((n, m) => n + m.bytes.length, 0)
          : 0;
        call?.commit(
          res,
          bytes,
          size,
          res.inlineError?.code,
          !!res.inlineError,
          sc,
          res.inlineError,
        );
        if (call) deliveries.set(res, call.telemetry);
        committed = true;
        return res;
      }
      const msg = (await res.json()) as {
        error?: {
          data?: { code?: string; retryable?: boolean; trace_id?: string };
          code?: string;
        };
        result?: {
          structuredContent?: unknown;
          isError?: boolean;
          content?: Array<{ type?: string; text?: string }>;
        };
      };
      let code = msg.error?.data?.code ?? msg.error?.code;
      if (msg.error?.data?.retryable !== undefined)
        msg.error.data.trace_id = trace;
      if (msg.result?.isError) {
        for (const part of msg.result.content ?? []) {
          if (part.type !== "text") continue;
          try {
            const f = JSON.parse(part.text ?? "") as {
              code?: string;
              [key: string]: unknown;
            };
            if (f?.code) code = f.code;
          } catch {}
        }
      }
      const serial = Date.now();
      const body = JSON.stringify(msg);
      call?.telemetry.span("serialize", serial);
      const data = msg.result?.structuredContent;
      if (
        call &&
        data &&
        typeof data === "object" &&
        "failed_calls" in data &&
        Array.isArray(data.failed_calls) &&
        data.failed_calls.length
      )
        call.telemetry.flags |= flags.swallowed;
      call?.commit(
        res,
        bytes,
        new TextEncoder().encode(body).length,
        code,
        msg.result?.isError,
        data ?? (msg.result?.isError ? undefined : msg.result),
        msg.error ?? (msg.result?.isError ? msg.result : undefined),
      );
      committed = true;
      const annotated: ToolResponse = new Response(body, {
        status: res.status,
        headers: res.headers,
      });
      if (call) deliveries.set(annotated, call.telemetry);
      if (res.inlineError) annotated.inlineError = res.inlineError;
      return annotated;
    } finally {
      if (!committed) {
        if (call) call.telemetry.deliveryFailed = true;
        call?.commit(res, bytes, 0, "INVALID_RESPONSE");
      }
    }
  }
  return { begin, annotate, flush };
}
export async function prune(db: D1Database) {
  const now = Date.now();
  await db.batch([
    sql`UPDATE usage_events SET status='unknown',duration_ms=${now}-created_at WHERE status='started' AND created_at<${now - 3600000}`.prepare(
      db,
    ),
    sql`DELETE FROM usage_daily WHERE day<${new Date(now - 364 * 86400000).toISOString().slice(0, 10)}`.prepare(
      db,
    ),
  ]);
  await rotate(db, true);
}
