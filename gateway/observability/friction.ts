import { gaps } from "./gaps";
import { unpack } from "./gzip";

// Compare exact argument payloads inside SQLite. Only get_file needs a private file-id join.
export const frictionSql = `WITH recent AS (
 SELECT id,seq,parent_id,service,tool,endpoint,credential_id,status,error_code,failure_stage,
 delivery_status,duration_ms,created_at,d1_rows_read FROM call_logs ORDER BY seq DESC LIMIT 500
)
SELECT l.id,l.parent_id,l.service,l.tool,l.status,l.error_code,l.failure_stage,l.delivery_status,
 l.duration_ms,l.created_at,l.d1_rows_read,p.spans_json,p.overflow_files_json,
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
export async function friction(rows: Row[]) {
  const hints: { signal: string; call_ids: string[]; value?: number }[] = [];
  const files = await Promise.all(rows.map(fileRead));
  const seen = new Set<string>();
  const childrenById = new Map<unknown, Row[]>();
  for (const row of rows)
    if (row.parent_id) {
      const children = childrenById.get(row.parent_id) ?? [];
      children.push(row);
      childrenById.set(row.parent_id, children);
    }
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
