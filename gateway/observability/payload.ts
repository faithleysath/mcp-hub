import { sql } from "../../shared/d1";
import { pack, bytes } from "./gzip";
import { redact } from "./redact";
import type { Telemetry } from "./telemetry";

export async function payload(
  db: D1Database,
  id: string,
  t: Telemetry,
  args: unknown,
  result: unknown,
  error: unknown,
  now: number,
  script: boolean,
) {
  const { code, ...rest } =
    script && args && typeof args === "object"
      ? (args as Record<string, unknown>)
      : { code: undefined };
  const { logs, ...output } =
    script && result && typeof result === "object"
      ? (result as Record<string, unknown>)
      : { logs: undefined };
  const fields = {
    args: script ? rest : args,
    code,
    result: t.overflowOriginal
      ? { ...t.overflowOriginal, overflow_file_ids: t.overflow }
      : script && result
        ? output
        : result,
    logs: t.overflowOriginal ? undefined : (logs ?? t.logs),
    error_detail: error,
    discovery: t.discovery,
  };
  const blobs: Record<string, Uint8Array> = {};
  const sizes: Record<string, { size: number; excerpt: boolean }> = {};
  const spans = JSON.stringify(t.spans),
    files = JSON.stringify(t.overflow);
  let stored = bytes(spans) + bytes(files);
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    const text = redact(
      typeof value === "string" ? value : JSON.stringify(value),
      t.issued,
    );
    const { blob, size, excerpt } = await pack(
      text,
      key === "result" && !script ? t.overflow : [],
    );
    blobs[key] = new Uint8Array(blob);
    sizes[key] =
      key === "result" && t.overflowOriginal
        ? { size: t.overflowOriginal.bytes, excerpt: true }
        : { size, excerpt };
    stored += blob.byteLength;
  }
  const meta = JSON.stringify(sizes);
  return sql`INSERT INTO call_payloads(call_id,seq,args_gz,code_gz,result_gz,logs_gz,error_detail_gz,discovery_gz,spans_json,overflow_files_json,sizes_json,stored_bytes,created_at)
 SELECT id,seq,${blobs.args ?? null},${blobs.code ?? null},${blobs.result ?? null},${blobs.logs ?? null},${blobs.error_detail ?? null},${blobs.discovery ?? null},${spans},${files},${meta},${stored + bytes(meta)},${now} FROM call_logs WHERE id=${id}`.prepare(
    db,
  );
}
