import { atIndex } from "../../shared/indexed";
import { afterEach, it, expect, vi } from "vitest";
import { strip } from "../../gateway/codemode";
import { fixture } from "./db";
import { inline, adapters } from "../../gateway/adapters";
import gateway, { type Env } from "../../gateway/router";
import { cleanFiles, complete, reserve } from "../../gateway/policy/files";
import { createFilesPort } from "../../gateway/policy/files";
import {
  attachImageBlocks,
  ImageExportCollector,
} from "../../gateway/codemode/images";
import type { StagedImage } from "../../shared/files-port";
afterEach(() => vi.restoreAllMocks());
it("aligns short PUT windows and rejects extensions past the absolute lifetime", async () => {
  const { call, db } = setup();
  const upload = await call("create_upload", {
    name: "test.txt",
    size_bytes: 3,
    mime_type: "text/plain",
    ttl_sec: 60,
  });
  expect(upload.file_id).toMatch(/^f_[0-9a-z]{12}$/);
  expect(new URL(upload.upload.url).searchParams.get("X-Amz-Expires")).toBe(
    "60",
  );
  expect(db.prepare("SELECT expires_at,upload_until FROM files").get()).toEqual(
    {
      expires_at: upload.upload.expires_at,
      upload_until: upload.upload.expires_at,
    },
  );
  db.exec("UPDATE files SET upload_until=1");
  expect(
    (await call("complete_upload", { file_id: upload.file_id })).code,
  ).toBe("NOT_FOUND");
  const { file } = await call("put_file", { name: "text.txt", content: "abc" });
  db.exec("UPDATE files SET created_at=created_at-86400000");
  const extend = (ttl_sec: number) =>
    call("update_file", { file_id: file.file_id, ttl_sec });
  expect((await extend(2592000)).code).toBe("LIMIT_EXCEEDED");
  expect((await extend(60)).file.file_id).toBe(file.file_id);
});
it("rejects biased bytes and refills before issuing a file ID", async () => {
  const { call } = setup();
  const random = vi.spyOn(crypto, "getRandomValues");
  random.mockImplementationOnce((buffer) => {
    (buffer as Uint8Array).fill(255).set([252, 253, 254, 255, 0, 35, 36, 251]);
    return buffer;
  });
  random.mockImplementationOnce((buffer) => {
    (buffer as Uint8Array).fill(10);
    return buffer;
  });
  const { file } = await call("put_file", { name: "a", content: "a" });
  expect(file.file_id).toBe("f_0z0zaaaaaaaa");
});
it("isolates file and link IDs and pages past only current file records", async () => {
  const { call, db, env } = setup();
  const { file, link } = await call("put_file", {
    name: "a",
    content: "a",
    create_link: true,
  });
  const { file: other } = await call("put_file", { name: "b", content: "b" });
  expect(file.file_id).toMatch(/^f_[0-9a-z]{12}$/);
  expect(link.link_id).toMatch(/^l_[0-9a-z]{12}$/);
  const old = crypto.randomUUID(),
    now = Date.now();
  db.prepare(
    "INSERT INTO files VALUES(?, 'obsolete','x','text/plain','text','files','ready',1,1,'tag',?,?,0)",
  ).run(old, now + 1, now + 60000);
  const page = await call("list_files", { limit: 1 });
  expect(page.next_cursor).toMatch(/^\d{13}:f_[0-9a-z]{12}$/);
  const last = await call("list_files", { cursor: page.next_cursor, limit: 1 });
  expect(last.next_cursor).toBeNull();
  expect(new Set([page.items[0].file_id, last.items[0].file_id])).toEqual(
    new Set([file.file_id, other.file_id]),
  );
  for (const file_id of [
    old,
    link.link_id,
    "f_12345678901",
    "f_1234567890123",
    "f_12345678901A",
  ]) {
    expect((await call("get_file", { file_id })).code).toBe(
      "INVALID_ARGUMENTS",
    );
    expect(
      (await call("list_files", { cursor: now + ":" + file_id })).code,
    ).toBe("INVALID_ARGUMENTS");
  }
  expect(
    (await call("delete_files", { file_ids: [file.file_id, link.link_id] }))
      .code,
  ).toBe("INVALID_ARGUMENTS");
  expect((await call("revoke_link", { link_id: file.file_id })).code).toBe(
    "INVALID_ARGUMENTS",
  );
  db.prepare("UPDATE files SET expires_at=1 WHERE id=?").run(old);
  await cleanFiles(env);
  expect(
    db.prepare("SELECT id FROM files WHERE id=?").get(old),
  ).toBeUndefined();
});
function setup() {
  const { DB, db } = fixture();
  const objects = new Map<string, Uint8Array<ArrayBuffer>>();
  const env = {
    DB,
    FILES: {
      put: async (k: string, b: Uint8Array<ArrayBuffer>) => {
        objects.set(k, b);
        return { etag: "fixture", size: b.length };
      },
      delete: async (keys: string | string[]) => {
        for (const key of [keys].flat()) objects.delete(key);
      },
      head: async (k: string) =>
        objects.has(k)
          ? { size: objects.get(k)!.length, etag: "fixture" }
          : null,
      get: async (k: string, { range }: any) => {
        const b = objects.get(k)!;
        return new Response(
          range ? b.slice(range.offset, range.offset + range.length) : b,
        );
      },
    },
    AUTH_PERIMETER: { limit: async () => ({ success: true }) },
    ASSETS: { fetch: vi.fn(async () => new Response("portal")) },
    R2_ACCOUNT_ID: "a".repeat(32),
    R2_ACCESS_KEY_ID: "fixture",
    R2_SECRET_ACCESS_KEY: "fixture",
  } as unknown as Env;
  async function call(tool: string, args: object) {
    const res = await adapters.files({
      signal: new AbortController().signal,
      env,
      id: 1,
      tool,
      data: { params: { arguments: args } },
    } as any);
    const { result } = await res.json<any>();
    return result.structuredContent ?? JSON.parse(result.content[0].text);
  }
  const request = (url: string, init?: RequestInit) =>
    gateway.fetch(new Request(url, init), env, {} as ExecutionContext);
  return { env, db, call, objects, request };
}
it("reassembles a 65 KiB JSON file before parsing", async () => {
  const { call, objects } = setup();
  const { file } = await call("put_file", { name: "data.json", content: "{}" });
  const value = { x: "a".repeat(65 * 1024 - 8) };
  objects.set(
    atIndex([...objects.keys()], 0),
    new TextEncoder().encode(JSON.stringify(value)),
  );
  let offset = 0,
    joined = "";
  for (;;) {
    const chunk = await call("get_file", {
      file_id: file.file_id,
      mode: "text",
      offset,
      max_chars: 8000,
    });
    joined += chunk.text;
    expect(chunk.has_more).toBe(chunk.next_offset !== null);
    if (!chunk.has_more) break;
    expect(chunk.next_offset).toBeGreaterThan(offset);
    offset = chunk.next_offset;
  }
  expect(offset).toBeGreaterThan(0);
  expect(JSON.parse(joined)).toEqual(value);
});
it("paginates UTF-8 and escaped previews within the raw run_code budget", async () => {
  const { call, objects } = setup();
  const { file } = await call("put_file", { name: "text.txt", content: "a" });
  const full = '汉😀"\\\n'.repeat(20000);
  objects.set(atIndex([...objects.keys()], 0), new TextEncoder().encode(full));
  let offset = 0,
    joined = "";
  do {
    const page = await call("get_file", {
      file_id: file.file_id,
      mode: "text",
      offset,
    });
    expect(page.text).not.toMatch(/[\uD800-\uDFFF]/u);
    const raw = strip(
      {
        structuredContent: page,
        content: [{ type: "text", text: JSON.stringify(page) }],
      },
      true,
    );
    expect(Buffer.byteLength(raw)).toBeLessThanOrEqual(131072);
    joined += page.text;
    expect(page.has_more).toBe(page.next_offset !== null);
    if (!page.has_more) break;
    expect(page.next_offset).toBe(offset + [...page.text].length);
    expect(page.next_offset).toBeGreaterThan(offset);
    offset = page.next_offset;
  } while (true);
  expect(offset).toBeGreaterThan(0);
  expect(joined).toBe(full);
});

it("continues past a failed R2 delete across batches and retries the tombstone next run", async () => {
  const { env, db, objects } = setup();
  const insert = db.prepare(
    "INSERT INTO files VALUES(?,?, 'x','text/plain','text','files','ready',1,1,'tag',0,1,0)",
  );
  for (let i = 0; i < 105; i++) {
    const id = String(i).padStart(3, "0");
    insert.run(id, id);
    objects.set(id, new Uint8Array([1]));
  }
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const remove = vi
    .spyOn(env.FILES, "delete")
    .mockRejectedValueOnce(Error("offline"));
  await cleanFiles(env);
  expect(log).toHaveBeenCalledOnce();
  expect(remove).toHaveBeenCalledTimes(2);
  expect(remove.mock.calls[0]?.[0]).toHaveLength(100);
  expect(objects.size).toBe(100);
  expect(
    db.prepare("SELECT id FROM files WHERE state='deleting'").all(),
  ).toHaveLength(100);
  await cleanFiles(env);
  expect(objects.size).toBe(0);
  expect(db.prepare("SELECT id FROM files").all()).toEqual([]);
});

it("isolates downloads from assets, streams ranges, hashes links and rechecks revocation", async () => {
  const { env, db, call, request, objects } = setup();
  for (const path of [
    "/",
    "/assets/app.js",
    "/servers",
    "/mcp",
    "/api/me",
    "/auth/github",
  ])
    expect((await request("https://dl.isok.dev" + path)).status).toBe(404);
  expect(env.ASSETS.fetch).not.toHaveBeenCalled();
  expect(await (await request("https://mcp.isok.dev/")).text()).toBe("portal");
  const { file, link } = await call("put_file", {
    name: "示例.html",
    mime_type: "text/html",
    content: "abcdef",
    create_link: true,
    ttl_sec: 60,
  });
  expect(file.size_bytes).toBe(6);
  expect(file.etag).toBe("fixture");
  expect(link.expires_at).toBe(file.expires_at);
  expect(link.url).toMatch(/^https:\/\/dl\.isok\.dev\/d\/[\w-]{43}$/);
  expect(
    JSON.stringify(db.prepare("SELECT * FROM file_links").get()),
  ).not.toContain(link.url.split("/").pop());
  const a = { file_id: file.file_id };
  expect(
    await call("get_file", { ...a, mode: "text", offset: 1, max_chars: 2 }),
  ).toMatchObject({ text: "bc", next_offset: 3 });
  expect(JSON.stringify(await call("get_file", a))).not.toContain(link.url);
  expect((await call("list_files", {})).items).toEqual([file]);
  const res = await request(link.url, {
    headers: { Range: "bytes=-2", Cookie: "test=ignored" },
  });
  expect(res.status).toBe(206);
  expect(await res.text()).toBe("ef");
  expect(res.headers.get("Content-Type")).toBe("application/octet-stream");
  expect(res.headers.has("Set-Cookie")).toBe(false);
  expect(res.headers.get("Content-Security-Policy")).toContain("sandbox");
  expect(
    (await request(link.url, { headers: { Range: "bytes=2-4,5-6" } })).status,
  ).toBe(416);
  expect((await request(link.url, { method: "HEAD" })).status).toBe(200);
  await call("revoke_link", { link_id: link.link_id });
  expect((await request(link.url, { method: "HEAD" })).status).toBe(404);
  await call("delete_files", { file_ids: [a.file_id] });
  expect(objects.size).toBe(0);
  expect(db.prepare("SELECT * FROM file_links").all()).toHaveLength(0);
  expect(db.prepare("SELECT * FROM usage_daily").all()).toEqual([]);
});
it("pages only active shares across files without exposing download credentials", async () => {
  const { call, db } = setup();
  const issued = [];
  for (const name of ["a", "b", "c", "d", "e"])
    issued.push(
      await call("put_file", { name, content: "text", create_link: true }),
    );
  const [a, b, c, d, e] = issued;
  await call("revoke_link", { link_id: c.link.link_id });
  db.prepare("UPDATE file_links SET expires_at=1 WHERE id=?").run(
    d.link.link_id,
  );
  db.prepare("UPDATE files SET expires_at=1 WHERE id=?").run(e.file.file_id);
  const first = await call("list_links", { limit: 1 });
  expect(first.next_cursor).toMatch(/^\d{13}:l_/);
  const last = await call("list_links", {
    limit: 1,
    cursor: first.next_cursor,
  });
  expect(last.next_cursor).toBeNull();
  expect([...first.items, ...last.items]).toEqual(
    expect.arrayContaining(
      [a, b].map(({ file, link }) => ({
        file_id: file.file_id,
        link_id: link.link_id,
        filename: link.filename,
        created_at: link.created_at,
        expires_at: link.expires_at,
      })),
    ),
  );
});
it("exposes only active direct reservations and keeps deletion protection until the PUT deadline", async () => {
  const { call, db } = setup();
  const create = () =>
    call("create_upload", {
      name: "pending.txt",
      mime_type: "text/plain",
      size_bytes: 7,
    });
  const expired = await create();
  db.prepare("UPDATE files SET upload_until=1 WHERE id=?").run(expired.file_id);
  const internal = await create();
  db.prepare("UPDATE files SET upload_until=0 WHERE id=?").run(
    internal.file_id,
  );
  const { file_id, upload } = await create();
  expect((await call("list_files", {})).items).toEqual([]);
  const list = () => call("list_files", { state: "pending" });
  const { items } = await list();
  expect(items).toMatchObject([
    {
      state: "pending",
      file_id,
      upload_until: upload.expires_at,
      max_bytes: 7,
    },
  ]);
  expect(JSON.stringify(items)).not.toMatch(
    /object_key|etag|size_bytes|headers|url/,
  );
  expect(await call("get_file", { file_id })).toMatchObject({
    file: items[0],
    links: [],
  });
  for (const args of [
    { file_id: internal.file_id },
    { file_id: expired.file_id },
    { file_id, mode: "text" },
  ])
    expect((await call("get_file", args)).code).toBe("NOT_FOUND");
  expect(
    (await call("delete_files", { file_ids: [file_id] })).deleted_ids,
  ).toEqual([file_id]);
  expect((await list()).items).toEqual([]);
  expect(
    db.prepare("SELECT state FROM files WHERE id=?").get(file_id)?.state,
  ).toBe("deleting");
});
it("signs exact upload headers, refuses bad heads and never resurrects a deleting file", async () => {
  const { env, db, call, objects } = setup();
  const upload = await call("create_upload", {
    name: "test.bin",
    size_bytes: 3,
    mime_type: "application/octet-stream",
  });
  const url = new URL(upload.upload.url);
  expect(upload.upload).toMatchObject({
    method: "PUT",
    headers: [
      { name: "Content-Type", value: "application/octet-stream" },
      { name: "Content-Length", value: "3" },
      { name: "If-None-Match", value: "*" },
    ],
  });
  expect(url.searchParams.get("X-Amz-SignedHeaders")).toBe(
    "content-length;content-type;host;if-none-match",
  );
  expect(url.searchParams.get("X-Amz-Expires")).toBe("900");
  const key = db.prepare("SELECT object_key FROM files").get()
    ?.object_key as string;
  objects.set(key, new Uint8Array(2));
  await expect(complete(env, upload.file_id)).rejects.toThrow();
  objects.set(key, new Uint8Array(4));
  await expect(complete(env, upload.file_id)).rejects.toThrow();
  objects.set(key, new Uint8Array(3));
  expect((await complete(env, upload.file_id)).changed).toBe(true);
  expect((await complete(env, upload.file_id)).changed).toBe(false);
  await call("delete_files", { file_ids: [upload.file_id] });
  expect(db.prepare("SELECT state FROM files").get()?.state).toBe("deleting");
  await expect(complete(env, upload.file_id)).rejects.toThrow();
  db.exec("UPDATE files SET upload_until=0");
  await cleanFiles(env);
  expect(db.prepare("SELECT * FROM files").all()).toHaveLength(0);
});
it("counts pending and deleting reservations and checks dependencies before writing", async () => {
  const { env, db, call } = setup();
  const input = { name: "x", mime_type: "text/plain", size_bytes: 104857600 };
  for (const name of ["x/y", "x\\y", "a\u202eb", "a\n", "界".repeat(61)])
    expect((await call("put_file", { name, content: "x" })).code).toBe(
      "INVALID_ARGUMENTS",
    );
  const bucket = env.FILES; Reflect.deleteProperty(env, "FILES");
  expect((await call("put_file", { name: "x", content: "test" })).code).toBe(
    "MAINTENANCE",
  );
  env.FILES = bucket;
  expect(db.prepare("SELECT * FROM files").all()).toHaveLength(0);
  const results = await Promise.allSettled(
    Array.from({ length: 104 }, () => reserve(env, input, "files", true)),
  );
  expect(results.filter((v) => v.status === "fulfilled")).toHaveLength(102);
  db.exec("UPDATE files SET state='deleting'");
  await expect(reserve(env, input, "files", true)).rejects.toMatchObject({
    code: "LIMIT_EXCEEDED",
  });
});
it("binds the source, checks kinds, and deduplicates GIF previews across both paths", async () => {
  const { env, call } = setup(),
    staged: StagedImage[] = [];
  const port = createFilesPort(
    env,
    "bilibili",
    staged,
    new AbortController().signal,
  );
  const input = {
    name: "sample.gif",
    bytes: new TextEncoder().encode("GIF89a"),
    source_service: "ai",
  };
  const file = await port.saveImage(input);
  expect(file.source_service).toBe("bilibili");
  expect(await port.stat(file.file_id)).toEqual(file);
  await expect(
    port.readBytes(file.file_id, { expectedKinds: ["text"] }),
  ).rejects.toThrow();
  await expect(port.readBytes(file.file_id, { maxBytes: 5 })).rejects.toThrow();
  const { stream } = await port.openStream(file.file_id, {
    range: { offset: 1, length: 2 },
  });
  expect(await new Response(stream).text()).toBe("IF");
  const pair = [{ ...file }, { ...file }];
  const blocks = await attachImageBlocks(pair, staged);
  expect(blocks).toHaveLength(2);
  expect(pair.map((f) => f.content_index)).toEqual([1, 1]);
  const collector = new ImageExportCollector();
  collector.add(atIndex(staged, 0));
  expect(await collector.export(pair)).toEqual(blocks.slice(1));
  expect((await call("get_file", { file_id: file.file_id })).file).toEqual(
    file,
  );
  expect((await call("list_files", {})).items).toEqual([file]);
  expect(
    (await call("get_file", { file_id: file.file_id, mode: "image" })).file
      .content_index,
  ).toBe(1);
  const big = new Uint8Array(2097153);
  big.set(input.bytes);
  const saved = await port.saveImage({ ...input, bytes: big });
  expect(staged).toHaveLength(1);
  expect(
    (await call("get_file", { file_id: saved.file_id, mode: "image" })).code,
  ).toBe("LIMIT_EXCEEDED");
  expect(await call("get_status", {})).toMatchObject({
    storage: { ready_files: 2, total_slots_used: 2, used_bytes: 2097159 },
    presign_available: true,
    by_service: [{ source_service: "bilibili", file_count: 2 }],
    limits: { image_preview_max_bytes: 2097152 },
  });
});
it("update_file replaces metadata and repeats appended text", async () => {
  const { call } = setup();
  const {
    file: { file_id },
  } = await call("put_file", { name: "a.txt", content: "a" });
  await call("update_file", {
    file_id,
    name: "b.md",
    mime_type: "text/markdown",
  });
  for (let i = 0; i < 2; i++)
    await call("update_file", { file_id, append_text: "b" });
  expect(await call("get_file", { file_id, mode: "text" })).toMatchObject({
    file: { name: "b.md", mime_type: "text/markdown" },
    text: "abb",
  });
});
it.each([true, false])(
  "reports missing append targets as unwritten only after successful cleanup (%s)",
  async (clean) => {
    const { env, call, objects, db } = setup();
    const { file } = await call("put_file", {
      name: "notes.txt",
      content: "a",
    });
    db.exec(
      "CREATE TRIGGER expire_append BEFORE UPDATE OF object_key ON files BEGIN DELETE FROM files WHERE id=OLD.id; SELECT RAISE(IGNORE); END",
    );
    if (!clean)
      vi.spyOn(env.FILES, "delete").mockRejectedValueOnce(Error("failed"));
    const res = await adapters.files({
      signal: new AbortController().signal,
      env,
      id: 1,
      tool: "update_file",
      data: {
        params: { arguments: { file_id: file.file_id, append_text: "b" } },
      },
    } as any);
    expect(res.inlineError?.code).toBe("NOT_FOUND");
    expect(res.inlineError?.noWrite).toBe(clean ? true : undefined);
    expect(objects.size).toBe(clean ? 1 : 2);
  },
);
it("rolls back failed direct puts and serializes competing appends with a new key", async () => {
  const { env, call, objects, db } = setup();
  vi.spyOn(env.FILES, "put").mockRejectedValueOnce(Error("offline"));
  expect((await call("put_file", { name: "x", content: "abc" })).code).toBe(
    "REQUEST_FAILED",
  );
  expect(db.prepare("SELECT * FROM files").all()).toHaveLength(0);
  const { file } = await call("put_file", { name: "notes.md", content: "a" });
  const first = atIndex([...objects.keys()], 0);
  const results = await Promise.all(
    ["b", "c"].map((append_text) =>
      call("update_file", { file_id: file.file_id, append_text }),
    ),
  );
  expect(results.filter((r) => r.code === "BUSY")).toHaveLength(1);
  expect(objects.size).toBe(1);
  expect(objects.has(first)).toBe(false);
  expect(
    (await call("get_file", { file_id: file.file_id, mode: "text" })).text,
  ).toMatch(/^a[bc]$/);
  const other = await call("put_file", { name: "a.svg", content: "<svg/>" });
  expect(
    (await call("get_file", { file_id: other.file.file_id, mode: "text" }))
      .text,
  ).toBe("<svg/>");
  const ids = [file.file_id, other.file.file_id];
  expect(
    await call("delete_files", {
      file_ids: [...ids, ...ids, "f_000000000000"],
    }),
  ).toMatchObject({ deleted_count: 2, deleted_ids: ids });
  expect(objects.size).toBe(0);
});
it("honors validators, download MIME isolation and independent throttling", async () => {
  const { env, call, request } = setup();
  const { file, link } = await call("put_file", {
    name: "a.json",
    content: "abcdef",
    create_link: true,
  });
  const full = await request(link.url);
  expect(full.headers.get("ETag")).toBe('"fixture"');
  const range = (tag: string) =>
    request(link.url, { headers: { Range: "Bytes= 1-2", "If-Range": tag } });
  const part = await range('"fixture"');
  expect(part.status).toBe(206);
  expect(await part.text()).toBe("bc");
  expect((await range('"stale"')).status).toBe(200);
  const safe = [
    "application/json",
    "text/markdown",
    "text/csv",
    "audio/flac",
    "audio/aac",
    "audio/webm",
  ];
  for (const mime_type of [
    ...safe,
    "image/svg+xml",
    "text/html",
    "application/javascript",
    "text/javascript",
    "application/xml",
    "text/xml",
  ]) {
    expect(
      (
        await call("update_file", {
          file_id: file.file_id,
          mime_type,
          name: "renamed",
        })
      ).file.name,
    ).toBe("renamed");
    expect(
      (await request(link.url, { method: "HEAD" })).headers.get("Content-Type"),
    ).toBe(safe.includes(mime_type) ? mime_type : "application/octet-stream");
  }
  const limit = vi
    .spyOn(env.AUTH_PERIMETER, "limit")
    .mockResolvedValue({ success: false });
  const res = await request(link.url);
  expect(res.status).toBe(429);
  expect(res.headers.get("Retry-After")).toBe("60");
  expect(limit).toHaveBeenCalledWith({ key: "download:unknown" });
});
it("binds the producer inside the adapter and never echoes a put preview", async () => {
  const { env } = setup();
  const args = { name: "test.gif", content: "R0lGODlh", encoding: "base64" };
  const c = {
    env,
    signal: new AbortController().signal,
    id: 1,
    tool: "put_file",
    data: { params: { arguments: args } },
  } as Parameters<typeof inline>[0];
  const saved = await adapters.files(c);
  expect(saved.headers.get("X-MCP-Cache")).toBe("bypass");
  const plain = await saved.json<any>();
  expect(plain.result.content).toHaveLength(1);
  const { tools } = await import("../../servers/files/tools");
  const result = await (
    await inline(
      c,
      "ai",
      [tools.find((t) => t.name === "put_file")!] as const,
      {
        put_file: async (
          _a: unknown,
          ctx: import("../../gateway/adapters/files").FileContext,
        ) => ({
          file: await ctx.files.saveImage({
            ...{
              source_service: "files",
              name: args.name,
              bytes: new TextEncoder().encode("GIF89a"),
            },
          }),
        }),
      },
    )
  ).json<any>();
  expect(result.result.structuredContent.file).toMatchObject({
    source_service: "ai",
    content_index: 1,
  });
  expect(result.result.content[1]).toMatchObject({
    type: "image",
    mimeType: "image/gif",
  });
  expect(JSON.parse(result.result.content[0].text)).toEqual(
    result.result.structuredContent,
  );
});
it("reloads evicted images and caps the aggregate preview byte budget", async () => {
  const { env } = setup(),
    staged: StagedImage[] = [];
  const port = createFilesPort(env, "ai", staged, new AbortController().signal);
  const collector = new ImageExportCollector();
  const files = [];
  for (let i = 0; i < 3; i++) {
    const bytes = new Uint8Array(1500000);
    bytes.set([255, 216, 255]);
    files.push(await port.saveImage({ name: "x.jpg", bytes }));
    collector.add(atIndex(staged, i));
  }
  const reload = vi.fn(async (id: string) =>
    staged.find((i) => i.file_id === id),
  );
  expect(await collector.export(files, reload)).toHaveLength(1);
  expect(reload).toHaveBeenCalledExactlyOnceWith(atIndex(files, 0).file_id);
  expect(atIndex(files, 1).content_index).toBeUndefined();
});
it("limits decoded bytes and returns larger text pages for non-raw calls", async () => {
  const { env, call } = setup();
  expect(
    (await call("put_file", { name: "a.txt", content: "界".repeat(21846) }))
      .code,
  ).toBe("LIMIT_EXCEEDED");
  for (const n of [49152, 49153]) {
    const result = await call("put_file", {
      name: "b",
      encoding: "base64",
      content: btoa("x".repeat(n)),
    });
    if (n === 49152) expect(result.file.size_bytes).toBe(n);
    else expect(result.code).toBe("LIMIT_EXCEEDED");
  }
  const { file } = await call("put_file", {
    name: "config.yaml",
    content: "界".repeat(21000),
  });
  const args = { file_id: file.file_id, mode: "text" };
  await call("update_file", {
    file_id: file.file_id,
    append_text: "界".repeat(21000),
  });
  const page = await adapters.files({
    internal: true,
    env,
    signal: new AbortController().signal,
    id: 1,
    tool: "get_file",
    data: { params: { arguments: args } },
  } as Parameters<typeof inline>[0]);
  expect((page.inline!.structuredContent as any).text.length).toBe(42000);
  expect((await call("get_file", args)).text.length).toBeLessThan(22000);
});
it("does not publish a pending upload when cancelled during R2 head", async () => {
  const { env, db } = setup();
  const abort = new AbortController();
  const row = await reserve(
    env,
    { name: "cancel.txt", mime_type: "text/plain", size_bytes: 3 },
    "files",
    true,
  );
  vi.spyOn(env.FILES, "head").mockImplementation(async () => {
    abort.abort();
    return { size: 3, etag: "fixture" } as R2Object;
  });
  await expect(complete(env, row.id, 3, abort.signal)).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(
    db.prepare("SELECT state FROM files WHERE id=?").get(row.id)?.state,
  ).toBe("pending");
  expect(db.prepare("SELECT * FROM usage_events").all()).toEqual([]);
});
