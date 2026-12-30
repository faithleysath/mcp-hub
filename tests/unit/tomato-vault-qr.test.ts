import { it, expect } from "vitest";
import { createHash } from "node:crypto";
import { encodeQrMatrix } from "../../gateway/apps/qr-matrix";
import {
  assertLibraryKey,
  chapterBodyKey,
  libraryStore,
} from "../../gateway/policy/library";
import type { Env } from "../../gateway/env";

it("encodes boolean QR matrices matching the cross-checked golden hash", () => {
  const fixed = encodeQrMatrix(
    "https://reading.snssdk.com/ucenter_web/app/sdk-next?code=test-golden-0123456789",
  );
  expect(fixed.length).toBe(45);
  expect(createHash("sha256").update(JSON.stringify(fixed)).digest("hex")).toBe(
    "5adf321f8c194d34ae225fc89d5768191ad1bb95132e7ac9f0dcdcb85bb90fd7",
  );

  const payload =
    "https://reading.snssdk.com/ucenter_web/app/sdk-next?token=" +
    "a".repeat(140) +
    "&next_url=https%3A%2F%2Freading.snssdk.com";
  const m = encodeQrMatrix(payload);
  const n = m.length;
  expect(n).toBeGreaterThan(50);
  for (const row of m) {
    expect(Array.isArray(row)).toBe(true);
    expect(row.every((x) => typeof x === "boolean")).toBe(true);
    expect(row.length).toBe(n);
  }
  // 4-module quiet zone on all four borders.
  for (let i = 0; i < n; i++) {
    expect(m[0]![i]).toBe(false);
    expect(m[n - 1]![i]).toBe(false);
    expect(m[i]![0]).toBe(false);
    expect(m[i]![n - 1]).toBe(false);
  }
  // Finder pattern centers inside quiet zone (offset + 3, offset + 3).
  expect(m[7]![7]).toBe(true);
  expect(m[7]![n - 8]).toBe(true);
  expect(m[n - 8]![7]).toBe(true);
  expect(encodeQrMatrix(payload)).toEqual(m);
});

it("restricts LIBRARY keys and routes only tomato/ prefixes to the private bucket", async () => {
  const hash = "a".repeat(64);
  const goodKey = chapterBodyKey(
    "7422707296066604094",
    "7422904810468295192",
    hash,
  );
  expect(goodKey).toBe(
    `tomato/chapters/7422707296066604094/7422904810468295192/${hash}.json.gz`,
  );
  expect(() => assertLibraryKey("f/2026-12/leak")).toThrow();
  expect(() => assertLibraryKey("tomato/../escape.json.gz")).toThrow();
  expect(() => assertLibraryKey("tomato/chapters/1/2/plain.json")).toThrow();
  expect(() =>
    assertLibraryKey("apps/tomato-novel/chapters/1/2/x.json.gz"),
  ).toThrow();

  const calls: string[] = [];
  const fakeR2 = {
    async put(key: string) {
      calls.push("put:" + key);
      return { key };
    },
    async get(key: string) {
      calls.push("get:" + key);
      return { key, arrayBuffer: async () => new Uint8Array([1, 2]).buffer };
    },
    async delete(keys: string | string[]) {
      calls.push("del:" + JSON.stringify(keys));
    },
    async list(opts: { prefix: string }) {
      calls.push("list:" + opts.prefix);
      return { objects: [], truncated: false };
    },
  };
  const fakeDb = {
    prepare: () => ({ bind: () => ({ run: async () => ({}) }) }),
  };
  const store = libraryStore({ LIBRARY: fakeR2, DB: fakeDb } as unknown as Env);
  await expect(store.put("f/escape", new Uint8Array([1]))).rejects.toThrow();
  expect(calls).toEqual([]);
  await store.put(goodKey, new Uint8Array([3, 1, 4]));
  expect(calls[0]).toBe("put:" + goodKey);
});
