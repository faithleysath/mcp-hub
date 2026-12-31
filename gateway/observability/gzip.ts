const encoder = new TextEncoder();
export const bytes = (s: string) => encoder.encode(s).length;
export async function pack(value: string, overflow: string[] = []) {
  const raw = encoder.encode(value);
  const excerpt = raw.length > 512 * 1024 || overflow.length > 0;
  const source = excerpt
    ? encoder.encode(
        JSON.stringify({
          bytes: raw.length,
          head: value.slice(0, Math.min(1024, Math.floor(value.length / 4))),
          tail: value.slice(
            Math.max(value.length - 1024, Math.ceil(value.length * 0.75)),
          ),
          overflow_file_ids: overflow,
        }),
      )
    : raw;
  const blob = await new Response(
    new Response(source).body!.pipeThrough(new CompressionStream("gzip")),
  ).arrayBuffer();
  return { blob, size: raw.length, excerpt };
}
export async function unpack(data: ArrayBuffer | number[] | Uint8Array) {
  return new Response(
    new Response(new Uint8Array(data)).body!.pipeThrough(
      new DecompressionStream("gzip"),
    ),
  ).text();
}
