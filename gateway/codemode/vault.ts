import { MetaError } from "./errors";
import { handle } from "../../shared/files";
export function base64(b: Uint8Array) {
  let s = "";
  for (let i = 0; i < b.length; i += 16384)
    s += String.fromCharCode(...b.subarray(i, i + 16384));
  return btoa(s);
}
export type Image = { type: "image"; mimeType: string; data: string };
export type Media = { mime: string; bytes: Uint8Array<ArrayBuffer> };
export type ToolResponse = Response & {
  inline?: { structuredContent: object; images: Media[] };
};
export function encodeImage({ mime, bytes }: Media): Image {
  return { type: "image", mimeType: mime, data: base64(bytes) };
}
function invalid(): never {
  throw new MetaError(
    "Invalid media handle or result depth",
    undefined,
    "INVALID_ARGUMENTS",
  );
}
export class MediaVault {
  private items = new Map<string, Media>();
  private size = 0;
  add(media: Media) {
    const { bytes, mime } = media;
    if (this.items.size >= 16 || this.size + bytes.length > 4 * 1024 ** 2)
      throw new MetaError(
        "Media collection limit",
        undefined,
        "LIMIT_EXCEEDED",
      );
    this.size += bytes.length;
    const key =
      "mh_" +
      Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) =>
        n.toString(16).padStart(2, "0"),
      ).join("");
    this.items.set(key, media);
    return {
      $media: key,
      kind: "image",
      mime_type: mime,
      size_bytes: bytes.length,
    };
  }
  resolve(value: unknown) {
    const a = handle.safeParse(value);
    if (!a.success || a.data.content_index !== undefined) return invalid();
    const item = this.items.get(a.data.$media);
    if (
      !item ||
      item.mime !== a.data.mime_type ||
      item.bytes.length !== a.data.size_bytes
    )
      return invalid();
    return item;
  }
  export(value: unknown) {
    const selected = new Map<string, number>(),
      images: Image[] = [];
    let size = 0;
    const visit = (v: any, depth: number) => {
      if (depth > 32) invalid();
      if (!v || typeof v !== "object") return;
      if (Object.hasOwn(v, "$media")) {
        const m = this.resolve(v);
        if (!selected.has(v.$media)) {
          if (images.length >= 8 || (size += m.bytes.length) > 2 * 1024 ** 2)
            throw new MetaError(
              "Media export limit",
              undefined,
              "RESULT_TOO_LARGE",
            );
          selected.set(v.$media, images.push(encodeImage(m)));
        }
        v.content_index = selected.get(v.$media);
      } else for (const child of Object.values(v)) visit(child, depth + 1);
    };
    visit(value, 0);
    return images;
  }
}
