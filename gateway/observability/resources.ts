import type { Env } from "../env";
import { sql } from "../../shared/d1";
import { callId, traceId } from "./ids";
import { rotate } from "./quota";
import { Telemetry } from "./telemetry";

export function resources(env: Env) {
  const t = env.trace?.telemetry;
  if (!t) return;
  return (t.details.resources ??= {
    r2_ops: 0,
    class_a: 0,
    class_b: 0,
    delete: 0,
    read_bytes: 0,
    write_bytes: 0,
    failed: 0,
  });
}
export function recordBytes(env: Env, bytes: number, external = false) {
  const stats = resources(env);
  if (!stats) return;
  stats.write_bytes += bytes;
  if (external) {
    stats.class_a++;
    stats.r2_ops++;
  }
}
export async function r2<T>(
  env: Env,
  op: "class_a" | "class_b" | "delete",
  request: Promise<T>,
  units = 1,
) {
  const stats = resources(env);
  if (!stats) return request;
  stats.r2_ops++;
  stats[op] += units;
  try {
    const value = await request;
    if (
      op === "class_b" &&
      value &&
      typeof value === "object" &&
      "body" in value &&
      value.body
    ) {
      const range = "range" in value && value.range;
      const size =
        range && typeof range === "object" && "length" in range
          ? range.length
          : "size" in value && value.size;
      if (typeof size === "number") stats.read_bytes += size;
    }
    return value;
  } catch (error) {
    stats.failed++;
    throw error;
  }
}

export async function systemCall<T>(
  env: Env,
  service: "workers_ai" | "r2",
  tool: string,
  run: (job: Env) => Promise<T>,
  trace = traceId(),
) {
  const telemetry = new Telemetry(),
    id = callId(),
    start = Date.now();
  let status = "error";
  try {
    const result = await run({
      ...env,
      trace: { trace_id: trace, call_id: id, telemetry },
    });
    status = "ok";
    return result;
  } finally {
    try {
      await sql`INSERT INTO call_logs(id,trace_id,service,tool,endpoint,auth_kind,credential_id,auth_label,status,http_status,duration_ms,req_bytes,res_bytes,created_at,entry_mode,build_version,meta_json) VALUES(${id},${trace},${service},${tool},'system','system','system','system',${status},${status === "ok" ? 200 : 500},${Date.now() - start},0,0,${start},'system',${env.CF_VERSION?.id ?? null},${JSON.stringify(telemetry.details)})`
        .prepare(env.DB)
        .run();
      await rotate(env.DB);
    } catch {
      console.error("System call log failed", service);
    }
  }
}
