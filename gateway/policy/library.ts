import type { Env } from "../env";
import { measured } from "./files";

export function hasLibrary(env: Env) {
  return !!env.LIBRARY;
}
export const LIBRARY_PREFIX = "tomato/" as const;
export const MAX_LIBRARY_OBJECT_BYTES = 64 * 1024 * 1024;

export type LibraryObject = {
  key: string;
  bytes: Uint8Array;
  customMetadata?: Record<string, string>;
};

export interface LibraryBlobStore {
  put(
    key: string,
    body: Uint8Array,
    opts?: {
      contentType?: string;
      customMetadata?: Record<string, string>;
      onlyIfAbsent?: boolean;
    },
  ): Promise<boolean>;
  get(key: string): Promise<LibraryObject | null>;
  delete(keys: string | string[]): Promise<void>;
  list(
    prefix: string,
    cursor?: string,
    limit?: number,
  ): Promise<{ keys: string[]; cursor?: string; truncated: boolean }>;
}

export function assertLibraryKey(key: string): string {
  if (
    !key.startsWith(LIBRARY_PREFIX) ||
    key.length < 9 ||
    key.length > 1024 ||
    key.includes("..") ||
    key.includes("//") ||
    !/^tomato\/(chapters\/[0-9]{1,24}\/[0-9]{1,24}\/[a-f0-9]{64}\.json\.gz|snapshots\/[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+\.jsonl\.gz|\/manifest\.json))$/.test(
      key,
    )
  )
    throw new Error("Invalid library object key");
  return key;
}

export function assertLibraryPrefix(prefix: string): string {
  if (
    !prefix.startsWith(LIBRARY_PREFIX) ||
    prefix.includes("..") ||
    prefix.includes("//")
  )
    throw new Error("Invalid library prefix");
  return prefix;
}

export function chapterBodyKey(
  bookId: string,
  itemId: string,
  contentHash: string,
): string {
  return assertLibraryKey(
    `tomato/chapters/${bookId}/${itemId}/${contentHash}.json.gz`,
  );
}

export function libraryStore(env: Env): LibraryBlobStore {
  return {
    async put(key, body, opts = {}) {
      assertLibraryKey(key);
      if (body.byteLength < 1 || body.byteLength > MAX_LIBRARY_OBJECT_BYTES)
        throw new Error("Invalid library object size");
      const result = await measured(env, "class_a", () =>
        env.LIBRARY.put(key, body, {
          httpMetadata: {
            contentType: opts.contentType ?? "application/gzip",
          },
          ...(opts.customMetadata
            ? { customMetadata: opts.customMetadata }
            : {}),
          ...(opts.onlyIfAbsent !== false
            ? { onlyIf: { etagDoesNotMatch: "*" } }
            : {}),
        }),
      );
      if (result) {
        await measured(env, "write_bytes", async () => true, body.byteLength);
        return true;
      }
      return false;
    },
    async get(key) {
      assertLibraryKey(key);
      const obj = await measured(env, "class_b", () => env.LIBRARY.get(key));
      if (!obj || !("body" in obj)) return null;
      const bytes = new Uint8Array(await obj.arrayBuffer());
      return {
        key: obj.key,
        bytes,
        ...(obj.customMetadata ? { customMetadata: obj.customMetadata } : {}),
      };
    },
    async delete(keys) {
      const list = (Array.isArray(keys) ? keys : [keys]).map(assertLibraryKey);
      if (list.length)
        await measured(
          env,
          "delete",
          () => env.LIBRARY.delete(list),
          list.length,
        );
    },
    async list(prefix, cursor, limit = 100) {
      assertLibraryPrefix(prefix);
      const res = await measured(env, "class_a", () =>
        env.LIBRARY.list({
          prefix,
          ...(cursor !== undefined ? { cursor } : {}),
          limit: Math.min(1000, Math.max(1, limit)),
        }),
      );
      return {
        keys: res.objects.map((o) => o.key),
        ...(res.truncated ? { cursor: res.cursor } : {}),
        truncated: res.truncated,
      };
    },
  };
}
