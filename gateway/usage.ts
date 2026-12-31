import { sql } from "../shared/d1";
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
    db = env.DB;
  try {
    await sql`INSERT INTO usage_events(id,trace_id,call_id,provider,model_or_op,unit_type,status,meta_json,created_at) VALUES(${id},${env.trace.trace_id},${env.trace.call_id},${provider},${op},${type},'started','{}',${Date.now()})`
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
      await sql`UPDATE usage_events SET status=${status},units=${m.units ?? null},estimated_usd=${m.usd ?? null},provider_request_id=${request},meta_json=${JSON.stringify(m.meta ?? {})} WHERE id=${id} AND status='started'`
        .prepare(db)
        .run();
    } catch {
      console.error("Usage completion failed", provider, status);
    }
  };
}
