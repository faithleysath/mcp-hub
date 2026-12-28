import type { FileKind, FileObject } from "./files";

export type StagedImage = {
  file_id: string;
  mime: "image/jpeg" | "image/png" | "image/webp" | "image/gif";
  bytes: Uint8Array<ArrayBuffer>;
};

export interface SaveFileInput {
  name: string;
  mime_type?: string;
  body: Uint8Array<ArrayBuffer> | string | ReadableStream<Uint8Array>;
  size_bytes?: number;
  ttl_sec?: number;
}

export interface SaveImageInput {
  name: string;
  bytes: Uint8Array<ArrayBuffer>;
  mime_type?: string;
  ttl_sec?: number;
  preview?: boolean;
}

export interface FilesPort {
  save(input: SaveFileInput): Promise<FileObject>;

  saveImage(input: SaveImageInput): Promise<FileObject>;

  stat(fileId: string): Promise<FileObject>;

  readBytes(
    fileId: string,
    opts?: { maxBytes?: number; expectedKinds?: readonly FileKind[] },
  ): Promise<{ file: FileObject; bytes: Uint8Array<ArrayBuffer> }>;

  openStream(
    fileId: string,
    opts?: {
      maxBytes?: number;
      expectedKinds?: readonly FileKind[];
      range?: { offset: number; length?: number };
    },
  ): Promise<{ file: FileObject; stream: ReadableStream<Uint8Array> }>;

  attachPreview(fileId: string): Promise<FileObject>;
}
