import { codeMode } from "../../shared/tools";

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

function recoveryHint(id: string, mime: Mime, size: number) {
  const width = 48000;
  const large = size > width * codeMode.calls;
  const project =
    mime === "application/json"
      ? "const data=JSON.parse(s);return Object.keys(data??{}).slice(0,10);"
      : "return s.slice(0,200);";
  return `// ${large ? "超大文件优先回源缩小投影；每轮将 start 改为上轮 next_offset，按需筛选当前段。" : "在新 run_code 中执行，仅返回小投影。"}分片不可直接 JSON.parse，未读完请回源缩小投影或跨次续读。
const start=0;let offset=start,s="";
for(let i=0;i<${codeMode.calls};i++){
  const chunk=await hub.files.get_file({file_id:${JSON.stringify(id)},mode:"text",offset,max_chars:${width}});
  s+=${large ? "chunk.text.slice(0,Math.max(0,200-s.length))" : "chunk.text"};
  if(!chunk.has_more||chunk.next_offset==null){offset=null;break;}
  offset=chunk.next_offset;
}
${large ? "" : "if(start===0&&offset==null){" + project + "}"}
return {next_offset:offset,preview:s.slice(0,200)};`;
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
        hint: recoveryHint(file_id, mime_type, size),
      };
    } catch {
      total -= size;
      if (tool) count--;
      return;
    }
  };
}
