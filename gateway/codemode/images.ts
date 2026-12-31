import type { StagedImage } from "../../shared/files-port";
import { limits, fileObject } from "../../shared/files";
export function base64(b: Uint8Array) {
  let s = "";
  for (let i = 0; i < b.length; i += 16384)
    s += String.fromCharCode(...b.subarray(i, i + 16384));
  return btoa(s);
}
export type Image = { type: "image"; mimeType: string; data: string };
export type ToolResponse = Response & {
  inlineError?: {
    code: import("../../shared/failure").FailureCode;
    reason?: import("../adapters/failures").AccountReason | undefined;
    hint?: string | undefined;
    noWrite?: true | undefined;
    executed?: true;
  };
  inline?: { structuredContent: object; images: StagedImage[] };
};
export function encodeImage({ mime, bytes }: StagedImage): Image {
  return { type: "image", mimeType: mime, data: base64(bytes) };
}

export class ImageExportCollector {
  private eligible = new Map<string, number>();
  private cache = new Map<string, StagedImage>();
  private size = 0;
  add(image: StagedImage) {
    const { file_id: id, bytes } = image;
    if (
      bytes.length > limits.image_preview_max_bytes ||
      (!this.eligible.has(id) && this.eligible.size >= 64)
    )
      return;
    this.eligible.set(id, bytes.length);
    this.size -= this.cache.get(id)?.bytes.length ?? 0;
    this.cache.delete(id);
    this.cache.set(id, image);
    this.size += bytes.length;
    while (this.cache.size > 16 || this.size > 4194304) {
      const first = this.cache.values().next().value;
      if (!first) break;
      this.size -= first.bytes.length;
      this.cache.delete(first.file_id);
    }
  }
  async export(
    value: unknown,
    reload?: (id: string) => Promise<StagedImage | undefined>,
  ) {
    const selected = new Map<string, number>(),
      blocks: Image[] = [];
    const pending: unknown[] = [value];
    let remaining = limits.image_preview_max_bytes;
    while (pending.length) {
      const node = pending.pop();
      if (!node || typeof node !== "object") continue;
      const item = node as Record<string, unknown>;
      if (item.kind !== "image" || typeof item.file_id !== "string") {
        for (const child of Object.values(item).reverse()) pending.push(child);
        continue;
      }
      delete item.content_index;
      const id = item.file_id;
      const size = this.eligible.get(id);
      if (size === undefined || !fileObject.safeParse(item).success) continue;
      if (!selected.has(id)) {
        if (blocks.length >= 8 || size > remaining) continue;
        const image =
          this.cache.get(id) ?? (await reload?.(id).catch(() => undefined));
        if (!image || image.bytes.length > remaining) continue;
        remaining -= image.bytes.length;
        selected.set(id, blocks.push(encodeImage(image)));
      }
      item.content_index = selected.get(id);
    }
    return blocks;
  }
}
export async function attachImageBlocks(value: object, images: StagedImage[]) {
  const collector = new ImageExportCollector();
  for (const image of images) collector.add(image);
  const blocks = await collector.export(value, async (id) =>
    images.find((i) => i.file_id === id),
  );
  return [{ type: "text", text: JSON.stringify(value) }, ...blocks];
}
