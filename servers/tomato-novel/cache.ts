/**
 * Bounded in-isolate TTL cache for whole directory (600s) and raw chapter (3600s) payloads.
 * Avoids repeated heavy WASM fetches during pagination, outline inspection, anchor reads, and nav lookups.
 */
import type { JsonObject } from './normalize';

export const DIRECTORY_TTL_MS = 600_000;
export const CHAPTER_TTL_MS = 3_600_000;

interface Entry<T> {
  value: T;
  fetchedAt: string;
  expires: number;
  bytes: number;
}

export class IsolateCache<T = JsonObject> {
  private map = new Map<string, Entry<T>>();
  private totalBytes = 0;

  constructor(
    private readonly maxEntries = 64,
    private readonly maxBytes = 12 * 1024 * 1024,
  ) {}

  get(key: string, now = Date.now()): Entry<T> | undefined {
    const hit = this.map.get(key);
    if (!hit) return undefined;
    if (hit.expires <= now) {
      this.map.delete(key);
      this.totalBytes -= hit.bytes;
      return undefined;
    }
    // Refresh LRU order.
    this.map.delete(key);
    this.map.set(key, hit);
    return hit;
  }

  set(key: string, value: T, ttlMs: number, approxBytes: number, now = Date.now()): void {
    if (ttlMs <= 0 || approxBytes > this.maxBytes) return;
    const prev = this.map.get(key);
    if (prev) {
      this.map.delete(key);
      this.totalBytes -= prev.bytes;
    }
    while (
      this.map.size >= this.maxEntries ||
      this.totalBytes + approxBytes > this.maxBytes
    ) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.map.get(oldestKey)!;
      this.map.delete(oldestKey);
      this.totalBytes -= oldest.bytes;
    }
    this.map.set(key, { value, fetchedAt: new Date(now).toISOString(), expires: now + ttlMs, bytes: approxBytes });
    this.totalBytes += approxBytes;
  }

  clear(): void {
    this.map.clear();
    this.totalBytes = 0;
  }

  get size(): number {
    return this.map.size;
  }
}

export const directoryCache = new IsolateCache<JsonObject>(48, 12 * 1024 * 1024);
export const chapterCache = new IsolateCache<{ source: 'novel' | 'legacy_text'; payload: JsonObject }>(64, 8 * 1024 * 1024);

export function clearWorkerCaches(): void {
  directoryCache.clear();
  chapterCache.clear();
}
