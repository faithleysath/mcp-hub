import { sql } from "../shared/d1";
import { rotate } from "./observability/quota";
import type { Env } from "./env";
type Metric = {
  units?: number;
  usd?: number;
  request?: string | null;
  meta?: Record<string, number>;
};
export async function start(
  env: Env | undefined,
  provider: "r2" | "workers_ai",
  op: string,
  type: "bytes" | "ops" | "tokens",
) {
  const skip = async (
    _status: "failed" | "ok" | "unknown",
    _metric?: Metric,
  ) => {};
  if (!env?.trace) return skip;
  const id = crypto.randomUUID(),
    db = env.DB,
    now = Date.now(),
    trace = env.trace;
  try {
    if (!trace.telemetry)
      await sql`INSERT OR IGNORE INTO call_logs(id,trace_id,service,tool,endpoint,auth_kind,credential_id,auth_label,status,http_status,duration_ms,req_bytes,res_bytes,created_at,entry_mode,build_version) VALUES(${trace.call_id},${trace.trace_id},${provider},${op},'system','system','system','system','ok',200,0,0,0,${now},'system',${env.CF_VERSION?.id ?? null})`
        .prepare(db)
        .run();
    await sql`INSERT INTO usage_events(id,trace_id,call_id,provider,model_or_op,unit_type,status,meta_json,created_at) VALUES(${id},${env.trace.trace_id},${env.trace.call_id},${provider},${op},${type},'started','{}',${now})`
      .prepare(db)
      .run();
  } catch {
    console.error("Usage start failed", provider);
    return skip;
  }
  return async (status: "failed" | "ok" | "unknown", m: Metric = {}) => {
    try {
      const request =
        m.request && /^[a-zA-Z0-9-]{1,100}$/.test(m.request) ? m.request : null;
      await sql`UPDATE usage_events SET duration_ms=${Date.now() - now},status=${status},units=${m.units ?? null},estimated_usd=${m.usd ?? null},provider_request_id=${request},meta_json=${JSON.stringify(m.meta ?? {})} WHERE id=${id} AND status='started'`
        .prepare(db)
        .run();
      if (!trace.telemetry) {
        await sql`UPDATE call_logs SET duration_ms=${Date.now()}-created_at,status=CASE WHEN ${status}='ok' THEN status ELSE 'error' END WHERE id=${trace.call_id} AND auth_kind='system'`
          .prepare(db)
          .run();
        await rotate(db);
      }
    } catch {
      console.error("Usage completion failed", provider, status);
    }
  };
}
