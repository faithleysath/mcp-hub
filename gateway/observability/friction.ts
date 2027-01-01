import { driftLimit, observedEndpoints, type Drift } from "../../shared/drift";
import { OVERFLOW_POLICY } from "../codemode/overflow";
import { flags } from "./telemetry";
import { gaps } from "./gaps";
import { unpack } from "./gzip";

// Compare exact argument payloads inside SQLite. Only get_file needs a private file-id join.
export const frictionSql = `WITH recent AS (
 SELECT id,seq,parent_id,service,tool,endpoint,credential_id,status,error_code,failure_stage,
 delivery_status,duration_ms,created_at,d1_rows_read,flags,upstream_code,res_bytes,
 CASE WHEN json_valid(meta_json) THEN json_extract(meta_json,'$.drift') END AS drift FROM call_logs ORDER BY seq DESC LIMIT 500
)
SELECT l.id,l.parent_id,l.service,l.tool,l.status,l.error_code,l.failure_stage,l.delivery_status,
 l.duration_ms,l.created_at,l.d1_rows_read,l.flags,l.upstream_code,l.res_bytes,l.drift,p.spans_json,p.overflow_files_json,
 CASE WHEN l.tool='get_file' AND l.service='files' THEN hex(p.args_gz) END AS file_args,
 CASE WHEN (l.tool='run_code' AND p.code_gz IS NOT NULL) OR (l.tool<>'run_code' AND p.args_gz IS NOT NULL) THEN
 dense_rank() OVER (ORDER BY l.endpoint,l.credential_id,l.service,l.tool,p.args_gz,p.code_gz) END AS scope
FROM recent l LEFT JOIN call_payloads p ON p.call_id=l.id ORDER BY l.created_at,l.seq`;

type Row = Record<string, unknown>;
async function fileRead(row: Row) {
  if (typeof row.file_args !== "string" || !row.file_args) return;
  try {
    const bytes = Uint8Array.from(row.file_args.match(/../g) ?? [], (x) =>
      parseInt(x, 16),
    );
    const args = JSON.parse(await unpack(bytes));
    if (typeof args.file_id === "string")
      return {
        id: args.file_id as string,
        body: args.mode === "text" || args.mode === "image",
      };
  } catch {
    /* Missing or excerpted arguments cannot establish a match. */
  }
}
type Hint = {
  signal: string;
  call_ids: string[];
  value?: number;
  endpoint?: Drift["endpoint"];
  confidence?: "possible";
  count?: number;
};
function groups(rows: Row[], key: (row: Row) => string) {
  const result = new Map<string, Row[]>();
  for (const row of rows) {
    const k = key(row);
    const group = result.get(k) ?? [];
    group.push(row);
    result.set(k, group);
  }
  return result.values();
}
function events(row: Row): Drift[] {
  try {
    const raw = JSON.parse(String(row.drift ?? "[]"));
    return Array.isArray(raw)
      ? raw
          .slice(0, driftLimit)
          .filter((e) => e && observedEndpoints.includes(e.endpoint))
      : [];
  } catch {
    return [];
  }
}
function clusters(rows: Row[], hints: Hint[]) {
  const ids = (calls: Row[]) => calls.slice(-5).map((c) => String(c.id));
  const diagnostics = new Map(rows.map((r) => [r, events(r)]));
  const registrations = rows
    .map((row) => ({
      row,
      count: (
        JSON.parse(String(row.spans_json ?? "[]")) as { stage: string }[]
      ).filter((s) => s.stage === "tomato.device.register").length,
    }))
    .filter((r) => r.count);
  const count = registrations.reduce((n, r) => n + r.count, 0);
  if (count >= 3)
    hints.push({
      signal: "do_cold_register",
      count,
      call_ids: ids(registrations.map((r) => r.row)),
    });
  for (const endpoint of observedEndpoints) {
    const affected = rows.filter((r) =>
      diagnostics
        .get(r)!
        .some(
          (e) =>
            e.endpoint === endpoint &&
            (e.outcome === "shape" || e.outcome === "semantic"),
        ),
    );
    if (affected.length)
      hints.push({
        signal: "contract_drift",
        endpoint,
        count: affected.length,
        call_ids: ids(affected),
      });
  }
  const rounds = (calls: Row[]) =>
    new Set(calls.map((r) => r.parent_id ?? r.id)).size;
  const window = (calls: Row[], i: number) =>
    calls
      .slice(i)
      .filter(
        (c) => Number(c.created_at) - Number(calls[i]!.created_at) <= 300000,
      );
  for (const group of groups(
    rows.filter(
      (r) =>
        /^-?\d{1,10}$/.test(String(r.upstream_code)) &&
        ![0, 200].includes(Number(r.upstream_code)),
    ),
    (r) => JSON.stringify([r.service, r.upstream_code]),
  )) {
    for (let i = 0; i + 2 < group.length; i++) {
      const calls = window(group, i);
      if (calls.length < 3) continue;
      hints.push({
        signal: "upstream_code_cluster",
        count: calls.length,
        call_ids: ids(calls),
      });
      break;
    }
  }
  for (const group of groups(rows, (r) =>
    JSON.stringify([r.service, r.tool]),
  )) {
    const degraded = (r: Row) => Boolean(Number(r.flags) & flags.degraded);
    const bad = group.filter(degraded);
    if (
      bad.length >= 3 &&
      (bad.length * 2 >= group.length ||
        group.some(
          (_, i) => i >= 2 && group.slice(i - 2, i + 1).every(degraded),
        ))
    )
      hints.push({
        signal: "degraded_spike",
        count: bad.length,
        call_ids: ids(bad),
      });
    for (let i = 0; i + 2 < group.length; i++) {
      const calls = window(group, i);
      if (rounds(calls) < 3) continue;
      const read = calls.reduce((n, r) => n + Number(r.d1_rows_read ?? 0), 0);
      const pressure = calls.filter(
        (r) =>
          r.delivery_status === "overflow" ||
          Number(r.res_bytes) >= 0.9 * OVERFLOW_POLICY.toolInlineBytes ||
          diagnostics.get(r)!.some((e) => e.outcome === "empty"),
      );
      const readers = calls.filter((r) => Number(r.d1_rows_read) > 0);
      const costly = read >= 10000 && rounds(readers) >= 3;
      if (costly || rounds(pressure) >= 3) {
        const evidence = costly
          ? readers.sort(
              (a, b) => Number(a.d1_rows_read) - Number(b.d1_rows_read),
            )
          : pressure;
        hints.push({
          signal: "pagination_thrash",
          confidence: "possible",
          count: calls.length,
          value: read,
          call_ids: ids(evidence),
        });
        break;
      }
    }
  }
}
export async function friction(rows: Row[]) {
  const hints: Hint[] = [];
  const files = await Promise.all(rows.map(fileRead));
  const seen = new Set<string>();
  const childrenById = new Map<unknown, Row[]>();
  for (const row of rows)
    if (row.parent_id) {
      const children = childrenById.get(row.parent_id) ?? [];
      children.push(row);
      childrenById.set(row.parent_id, children);
    }
  // Parent counters can include child work. Aggregate only terminal calls.
  clusters(
    rows.filter((r) => !childrenById.has(r.id)),
    hints,
  );
  // Match a whole batch once, even when it contains identical child calls.
  function scope(row: Row) {
    const children = childrenById.get(row.id);
    const sources = row.tool === "run_code" && children ? children : [row];
    if (sources.some((c) => c.scope == null)) return;
    return JSON.stringify(sources.map((c) => c.scope).sort());
  }
  const roots = rows
    .filter((c) => !c.parent_id)
    .map((c) => ({ row: c, key: scope(c) }));
  for (const row of rows) {
    const add = (signal: string, related: Row[] = [], value?: number) =>
      hints.push({
        signal,
        call_ids: [row, ...related].map((x) => String(x.id)),
        ...(value !== undefined ? { value } : {}),
      });
    const children = childrenById.get(row.id) ?? [];
    const success = children.filter(
      (c) => c.status === "ok" && c.delivery_status === "ok",
    );
    if (
      success.length &&
      (row.status !== "ok" || row.delivery_status === "failed") &&
      !["compile", "validation", "child_validation"].includes(
        String(row.failure_stage),
      )
    )
      add("child_ok_parent_failed", success.slice(0, 3));
    if (Number(row.d1_rows_read) >= 10000)
      add("d1_rows_read", [], Number(row.d1_rows_read));
    const duration = Number(row.duration_ms);
    if (duration >= 3000 && row.spans_json) {
      const spans = JSON.parse(String(row.spans_json)).filter(
        (s: { stage: string }) =>
          ![
            "request",
            "run_code",
            "sandbox.exec",
            "adapter",
            "tomato.rpc",
            row.tool,
          ].includes(s.stage) &&
          !s.stage.startsWith("tomato.do.") &&
          !s.stage.endsWith(".residual"),
      );
      for (const c of children)
        spans.push({
          offset_ms: Number(c.created_at) - Number(row.created_at),
          duration_ms: Number(c.duration_ms),
        });
      const longest = Math.max(
        0,
        ...gaps(duration, spans).map((s) => s.duration_ms),
      );
      if (longest >= 3000 && longest >= duration / 2)
        add("unexplained_ms", [], longest);
    }
    const ids: string[] = JSON.parse(String(row.overflow_files_json ?? "[]"));
    const childFiles = new Set(
      children.flatMap(
        (c) => JSON.parse(String(c.overflow_files_json ?? "[]")) as string[],
      ),
    );
    const own = ids.filter((id) => !childFiles.has(id));
    if (!own.length) continue;
    const follows = (c: Row) =>
      Number(c.created_at) > Number(row.created_at) &&
      Number(c.created_at) - Number(row.created_at) <= 300000;
    let bodyRead = false;
    for (const id of own) {
      const failed: Row[] = [];
      for (const [i, c] of rows.entries()) {
        const file = files[i];
        if (!follows(c) || file?.id !== id) continue;
        if (c.status !== "ok" || c.delivery_status === "failed") failed.push(c);
        else if (file.body) {
          bodyRead = true;
          failed.length = 0;
        }
      }
      if (
        failed.length &&
        (failed.length > 1 || failed[0]!.error_code !== "INVALID_ARGUMENTS")
      )
        add("overflow_read_failed", failed.slice(0, 3));
    }
    const key = scope(row);
    if (key && !seen.has(key)) {
      const pulls = roots
        .filter(
          (c) => c.key === key && c.row.id !== row.parent_id && follows(c.row),
        )
        .map((c) => c.row);
      if (pulls.length >= 2) {
        seen.add(key);
        add("overflow_repeated_fetch", pulls.slice(0, 3));
        if (!bodyRead) add("overflow_possible_abandonment", pulls.slice(0, 2));
      }
    }
  }
  return {
    notice:
      "自动推测，待核线索。仅分析最近 500 条调用，未读文件仅在五分钟内重复同参数拉取时提示。",
    hints,
  };
}
