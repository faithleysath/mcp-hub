import type { Entry } from "../../catalog";
import { catalog } from "../../catalog";
import type { Env } from "../env";
import { blocked, snapshot, slugSchema, type Row } from "../upstreams/model";
import { call } from "../upstreams/transport";
import { valid } from "../upstreams/schema";
import { error, unavailable } from "./invoke";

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
    summary: row.summary,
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
      "SELECT id,slug,name,summary,enabled,auth_status,review_status,approved_hash,latest_hash,approved_snapshot_json FROM upstreams WHERE enabled=1 AND auth_status='ready' AND review_status='approved' AND approved_hash IS NOT NULL AND approved_hash=latest_hash",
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
  if (!tool || !valid(tool.inputSchema, args))
    return error(400, "参数不符合工具契约", id, undefined, -32602);
  try {
    if (t) {
      t.stage = "upstream";
      t.write = !tool.annotations.readOnlyHint;
    }
    const result = await call(env, entry, name, args, signal);
    if (t) t.executed = !result.isError;
    return Response.json(
      { jsonrpc: "2.0", id, result: wire ? wire(result) : result },
      { headers: { "X-MCP-Outcome": result.isError ? "tool_error" : "ok" } },
    );
  } catch {
    return unavailable(id, tool.annotations.readOnlyHint ? undefined : tool.id);
  }
}
