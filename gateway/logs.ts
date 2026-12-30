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
export function recorder(
  db: D1Database,
  ctx: ExecutionContext,
  endpoint: string,
  trace: string,
) {
  const rows: D1PreparedStatement[] = [];
  function begin(
    service: string,
    tool: string,
    args: unknown,
    auth: { id: string; kind: string; label: string },
    parent: string | null = null,
  ) {
    const call_id = crypto.randomUUID(),
      time = Date.now();
    return {
      call_id,
      trace_id: trace,
      commit(
        res: Response,
        bytes: number,
        size: number,
        code?: unknown,
        failed?: boolean,
      ) {
        const error = code !== undefined || failed || !res.ok;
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
        const label =
          /^[\p{L}\p{N} ._-]{1,64}$/u.test(auth.label) &&
          !/(?:mcp_|bearer|cookie|token|[\w-]{32})/i.test(auth.label)
            ? auth.label
            : "—";
        try {
          rows.push(
            db
              .prepare(
                "INSERT INTO call_logs(id,trace_id,parent_id,service,tool,endpoint,auth_kind,credential_id,auth_label,status,http_status,error_code,error_message,cache_status,duration_ms,req_bytes,res_bytes,args_preview,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
              )
              .bind(
                call_id,
                trace,
                parent,
                service,
                tool,
                endpoint,
                auth.kind,
                auth.id,
                label,
                status,
                res.status,
                reason,
                reason?.toLowerCase().replaceAll("_", " ") ?? null,
                cache === "hit" || cache === "miss" ? cache : "bypass",
                Date.now() - time,
                bytes,
                size,
                preview(args),
                time,
              ),
          );
          if (!parent)
            ctx.waitUntil(
              Promise.resolve()
                .then(() => db.batch(rows))
                .catch(() => console.error("Call log batch failed")),
            );
        } catch {
          console.error("Call log preparation failed");
        }
      },
    };
  }
  async function annotate(
    res: ToolResponse,
    call?: ReturnType<typeof begin>,
    bytes = 0,
  ) {
    if (!res.body) {
      if (call && res.inline) {
        const { structuredContent, images } = res.inline;
        call.commit(
          res,
          bytes,
          new TextEncoder().encode(JSON.stringify(structuredContent)).length +
            images.reduce((n, m) => n + m.bytes.length, 0),
        );
      } else call?.commit(res, bytes, 0);
      return res;
    }
    const msg = (await res.json()) as {
      error?: {
        data?: { code?: string; retryable?: boolean; trace_id?: string };
        code?: string;
      };
      result?: {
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
          if (f?.code) {
            code = f.code;
            part.text = JSON.stringify({ ...f, trace_id: trace });
          }
        } catch {}
      }
    }
    const body = JSON.stringify(msg);
    call?.commit(
      res,
      bytes,
      new TextEncoder().encode(body).length,
      code,
      msg.result?.isError,
    );
    const annotated: ToolResponse = new Response(body, {
      status: res.status,
      headers: res.headers,
    });
    if (res.inlineError) annotated.inlineError = res.inlineError;
    return annotated;
  }
  return { begin, annotate };
}
export async function prune(db: D1Database) {
  const now = Date.now(),
    day = 86400000;
  await db.batch([
    db
      .prepare(
        "UPDATE usage_events SET status='unknown' WHERE status='started' AND created_at<?",
      )
      .bind(now - 3600000),
    ...["call_logs", "usage_events"].map((table) =>
      db
        .prepare(
          "DELETE FROM " +
            table +
            " WHERE id IN (SELECT id FROM " +
            table +
            " WHERE created_at<? ORDER BY created_at LIMIT 2000)",
        )
        .bind(now - 30 * day),
    ),
    db
      .prepare("DELETE FROM usage_daily WHERE day<?")
      .bind(new Date(now - 364 * day).toISOString().slice(0, 10)),
  ]);
}
