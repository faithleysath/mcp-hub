import { services } from "../../shared/services";
import type { Env } from "../env";
import { health } from "../health";
import { runtime } from "../policy/runtime";
import { deny } from "./identity";
export async function calls(db: D1Database, q: URLSearchParams) {
  const conditions: string[] = [],
    values: (string | number)[] = [];
  for (const k of [
    "status",
    "service",
    "tool",
    "auth_kind",
    "credential_id",
    "trace_id",
  ]) {
    const value = q.get(k);
    if (value) {
      conditions.push(k + "=?");
      values.push(value);
    }
  }
  const search = q.get("search")?.trim();
  if (search) {
    conditions.push(
      "instr(lower(tool||' '||trace_id||' '||id||' '||auth_label||' '||coalesce(error_code,'')),lower(?))>0",
    );
    values.push(search);
  }
  if (q.has("since")) {
    const since = q.get("since")!,
      time = /^\d+$/.test(since) ? Number(since) : Date.parse(since);
    if (!Number.isSafeInteger(time)) return deny(400);
    conditions.push("created_at>=?");
    values.push(time);
  }
  const limit = Number(q.get("limit") ?? 30);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) return deny(400);
  if (q.has("cursor")) {
    const m = /^(\d+):([\w-]+)$/.exec(q.get("cursor")!);
    if (!m || !Number.isSafeInteger(Number(m[1]))) return deny(400);
    conditions.push("(created_at,id)<(?,?)");
    values.push(Number(m[1]), m[2]);
  }
  const { results } = await db
    .prepare(
      "SELECT *, (SELECT count(*) FROM call_logs child WHERE child.parent_id=call_logs.id) child_count FROM call_logs " +
        (conditions.length ? " WHERE " + conditions.join(" AND ") : "") +
        " ORDER BY created_at DESC,id DESC LIMIT ?",
    )
    .bind(...values, limit + 1)
    .all();
  const last = results[limit - 1];
  return Response.json({
    calls: results.slice(0, limit),
    next_cursor:
      results.length > limit ? last.created_at + ":" + last.id : null,
  });
}
export async function usage(db: D1Database, q: URLSearchParams) {
  const range = q.get("range") ?? "7d";
  if (!["7d", "30d"].includes(range)) return deny(400);
  const from = new Date(Date.now() - (parseInt(range) - 1) * 86400000)
    .toISOString()
    .slice(0, 10);
  const [daily, totals] = await Promise.all(
    [
      "SELECT * FROM usage_daily WHERE day>=? ORDER BY day DESC",
      "SELECT provider,model_or_op,unit_type,sum(units) units,sum(estimated_usd) estimated_usd,sum(call_count) call_count FROM usage_daily WHERE day>=? GROUP BY provider,model_or_op,unit_type",
    ].map(async (sql) => (await db.prepare(sql).bind(from).all()).results),
  );
  return Response.json({ daily, totals, from });
}
let snapshot: { time: number; services: Record<string, unknown> } | undefined;
export async function debug(env: Env, url: URL) {
  const db = env.DB,
    p = url.pathname,
    q = url.searchParams;
  if (p === "/api/debug/calls") return calls(db, q);
  if (p === "/api/debug/health") {
    const config = await runtime(db);
    if (
      q.get("live") === "1" ||
      !snapshot ||
      Date.now() - snapshot.time > 30000
    )
      snapshot = {
        time: Date.now(),
        services: await (await health(env)).json<Record<string, unknown>>(),
      };
    return Response.json({
      d1: true,
      ...snapshot,
      storage: snapshot.services.storage,
      upstreams: config.upstreams,
      models: config.models,
      enabled: Object.fromEntries(
        services.map(({ slug }) => [
          slug,
          config.services[slug]?.enabled !== false,
        ]),
      ),
    });
  }
  const id = /^\/api\/debug\/traces\/([\w-]+)$/.exec(p)?.[1];
  if (!id) return deny(404);
  const trace = await db
    .prepare("SELECT trace_id FROM call_logs WHERE trace_id=? OR id=? LIMIT 1")
    .bind(id, id)
    .first<string>("trace_id");
  if (!trace) return deny(404);
  const [logs, usage] = await Promise.all(
    ["call_logs", "usage_events"].map(
      async (t) =>
        (
          await db
            .prepare(
              "SELECT * FROM " +
                t +
                " WHERE trace_id=? ORDER BY created_at,rowid",
            )
            .bind(trace)
            .all()
        ).results,
    ),
  );
  const root = logs.find((r) => !r.parent_id);
  return Response.json({
    root,
    children: logs.filter((r) => r.parent_id),
    usage,
    summary: {
      trace_id: trace,
      calls: logs.length,
      errors: logs.filter((r) => r.status !== "ok").length,
      duration_ms: root?.duration_ms,
    },
  });
}
