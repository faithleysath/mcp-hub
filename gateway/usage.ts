import type { Provider } from "../shared/models";
import type { Env } from "./env";
type Metric = {
  units?: number;
  usd?: number;
  request?: string | null;
  meta?: Record<string, number>;
};
export async function start(
  env: Env | undefined,
  provider: Provider,
  op: string,
  type: "tokens" | "seconds" | "bytes" | "ops",
) {
  const skip = async (
    _status: "failed" | "ok" | "unknown",
    _metric?: Metric,
  ) => {};
  if (!env?.trace) return skip;
  const id = crypto.randomUUID(),
    db = env.DB;
  try {
    await db
      .prepare(
        "INSERT INTO usage_events(id,trace_id,call_id,provider,model_or_op,unit_type,status,meta_json,created_at) VALUES(?,?,?,?,?,?,'started','{}',?)",
      )
      .bind(
        id,
        env.trace.trace_id,
        env.trace.call_id,
        provider,
        op,
        type,
        Date.now(),
      )
      .run();
  } catch (error) {
    if (provider === "elevenlabs") throw error;
    console.error("Usage start failed", provider);
    return skip;
  }
  return async (status: "failed" | "ok" | "unknown", m: Metric = {}) => {
    try {
      const request =
        m.request && /^[a-zA-Z0-9-]{1,100}$/.test(m.request) ? m.request : null;
      await db
        .prepare(
          "UPDATE usage_events SET status=?,units=?,estimated_usd=?,provider_request_id=?,meta_json=? WHERE id=? AND status='started'",
        )
        .bind(
          status,
          m.units ?? null,
          m.usd ?? null,
          request,
          JSON.stringify(m.meta ?? {}),
          id,
        )
        .run();
    } catch {
      console.error("Usage completion failed", provider, status);
    }
  };
}
