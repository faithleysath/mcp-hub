export const OVERFLOW_POLICY = {
  finalInlineBytes: 32 * 1024,
  toolInlineBytes: 128 * 1024,
  maxSpillBytes: 2 * 1024 * 1024,
  maxSubToolSpills: 4,
  maxTotalSpillBytes: 4 * 1024 * 1024,
  ttlSec: 3600,
  finalPreviewBytes: 4096,
  toolPreviewBytes: 2048,
} as const;

type Mime = "application/json" | "text/plain";
export type OverflowInfo = {
  file_id: string;
  mime_type: Mime;
  total_bytes: number;
  expires_at: number;
  preview: string;
  preview_bytes: number;
  hint: string;
};
export type SpillSink = (
  input: {
    name: string;
    mime_type: Mime;
    bytes: Uint8Array<ArrayBuffer>;
    ttl_sec: number;
  },
  signal: AbortSignal,
) => Promise<Pick<OverflowInfo, "file_id" | "expires_at">>;

function truncateUtf8(bytes: Uint8Array, limit: number) {
  let end = Math.min(bytes.length, limit);
  while (end && end < bytes.length && (bytes[end]! & 0xc0) === 0x80) end--;
  return {
    preview: new TextDecoder("utf-8", { ignoreBOM: true }).decode(
      bytes.subarray(0, end),
    ),
    preview_bytes: end,
  };
}

export function createSpill(sink: SpillSink, signal: AbortSignal) {
  const policy = OVERFLOW_POLICY;
  let count = 0,
    total = 0;
  return async (
    bytes: Uint8Array<ArrayBuffer>,
    mime_type: Mime,
    tool?: string,
  ): Promise<OverflowInfo | undefined> => {
    const size = bytes.length;
    if (
      signal.aborted ||
      size > policy.maxSpillBytes ||
      total + size > policy.maxTotalSpillBytes ||
      (tool && count >= policy.maxSubToolSpills)
    )
      return;
    const label = tool
      ? "tool-" + tool.replace(/[^a-zA-Z0-9_-]+/g, "-").slice(0, 64)
      : "output";
    const ext = mime_type === "application/json" ? "json" : "txt";
    const name = `codemode-${label}-${Date.now()}.${ext}`;
    // Reserve before yielding so parallel tool calls share the same limits.
    if (tool) count++;
    total += size;
    try {
      const { file_id, expires_at } = await sink(
        { name, mime_type, bytes, ttl_sec: policy.ttlSec },
        signal,
      );
      return {
        file_id,
        expires_at,
        mime_type,
        total_bytes: size,
        ...truncateUtf8(
          bytes,
          tool ? policy.toolPreviewBytes : policy.finalPreviewBytes,
        ),
        hint: `请在 run_code 中用 hub.files.get_file({file_id:"${file_id}",mode:"text",offset:0,max_chars:8000}) 分段读取，筛选后返回。直接返回时请把 max_chars 控在 8000 以内。`,
      };
    } catch {
      total -= size;
      if (tool) count--;
      return;
    }
  };
}
