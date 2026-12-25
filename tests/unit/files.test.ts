import { afterEach, it, expect, vi } from "vitest";
import { strip } from "../../gateway/codemode";
import { fixture } from "./db";
import { adapters } from "../../gateway/adapters";
import gateway, { type Env } from "../../gateway/router";
import { cleanFiles, complete, reserve } from "../../gateway/policy/files";
import { policy } from "../../shared/policy";
import { validateR2 } from "../../servers/bilibili/stream";
import { MediaVault } from "../../gateway/codemode/vault";
afterEach(() => vi.restoreAllMocks());
it("aligns short PUT windows and rejects extensions past the absolute lifetime", async () => {
  const { call, db } = setup();
  const upload = await call("create_upload", {
    name: "test.txt",
    size_bytes: 3,
    mime_type: "text/plain",
    ttl_sec: 60,
  });
  expect(new URL(upload.upload_url).searchParams.get("X-Amz-Expires")).toBe(
    "60",
  );
  expect(db.prepare("SELECT expires_at,upload_until FROM files").get()).toEqual(
    { expires_at: upload.expires_at, upload_until: upload.expires_at },
  );
  db.exec("UPDATE files SET upload_until=1");
  expect(
    (await call("complete_upload", { file_id: upload.file_id })).code,
  ).toBe("NOT_FOUND");
  const { file } = await call("put_file", { name: "text.txt", content: "abc" });
  db.exec("UPDATE files SET created_at=created_at-86400000");
  const extend = (ttl_sec: number) =>
    call("extend_file", { file_id: file.file_id, ttl_sec });
  expect((await extend(2592000)).code).toBe("LIMIT_EXCEEDED");
  expect((await extend(60)).file.file_id).toBe(file.file_id);
});
function setup() {
  const { DB, db } = fixture();
  const objects = new Map<string, Uint8Array<ArrayBuffer>>();
  const env = {
    DB,
    FILES: {
      put: async (k: string, b: Uint8Array<ArrayBuffer>) => objects.set(k, b),
      delete: async (k: string) => objects.delete(k),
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
it("decodes HK images once for saving and vision, encoding only selected handles", async ({
  onTestFinished,
}) => {
  const { env, objects } = setup();
  const run = vi.fn(async () => ({ response: "frame" }));
  Object.assign(env, { BILIBILI_ORIGIN_KEY: "test", AI: { run } });
  const block = { type: "image", mimeType: "image/jpeg", data: "/9j/" };
  vi.stubGlobal("fetch", async () =>
    Response.json({
      structuredContent: {
        video: "av123",
        part: 1,
        source: "dash",
        frames: [{ requested: 1, actual: 1, width: 1, height: 1 }],
      },
      content: [block],
    }),
  );
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  const decode = vi.spyOn(globalThis, "atob"),
    encode = vi.spyOn(globalThis, "btoa");
  const res = await adapters.bilibili({
    internal: true,
    env,
    signal: AbortSignal.timeout(5000),
    id: 1,
    tool: "get_frames",
    data: {
      params: {
        arguments: {
          video: "av123",
          timestamps: [1],
          delivery: { save_to_files: true, describe_image: true },
        },
      },
    },
  } as any);
  const { images, structuredContent } = res.inline!;
  expect(images[0].bytes).toBe([...objects.values()][0]);
  expect(structuredContent).toMatchObject({ descriptions: ["frame"] });
  expect(decode.mock.calls.filter(([v]) => v === block.data)).toHaveLength(1);
  const pixels = () => encode.mock.calls.filter(([v]) => v === "\xff\xd8\xff");
  expect(pixels()).toHaveLength(1); // vision data URL only
  const vault = new MediaVault();
  const value = JSON.parse(
    strip({ structuredContent, content: [] }, vault, false, images),
  );
  expect(vault.resolve(value.images[0]).bytes).toBe(images[0].bytes);
  expect(vault.export({})).toEqual([]);
  expect(pixels()).toHaveLength(1);
  expect(vault.export(value)).toEqual([block]);
  expect(pixels()).toHaveLength(2);
});

it("paginates UTF-8 and escaped previews within the raw run_code budget", async () => {
  const { call, objects } = setup();
  const { file } = await call("put_file", { name: "text.txt", content: "a" });
  const full = '汉😀"\\\n'.repeat(20000);
  objects.set([...objects.keys()][0], new TextEncoder().encode(full));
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
      new MediaVault(),
      true,
    );
    expect(Buffer.byteLength(raw)).toBeLessThanOrEqual(131072);
    joined += page.text;
    if (page.next_offset === null) break;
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
  expect(remove).toHaveBeenCalledTimes(105);
  expect([...objects.keys()]).toEqual(["000"]);
  expect(db.prepare("SELECT id,state FROM files").all()).toEqual([
    { id: "000", state: "deleting" },
  ]);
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
  await call("delete_file", a);
  expect(objects.size).toBe(0);
  expect(db.prepare("SELECT * FROM file_links").all()).toHaveLength(0);
  expect(
    db
      .prepare("SELECT units FROM usage_daily WHERE model_or_op='write_bytes'")
      .get()?.units,
  ).toBe(6);
});
it("signs exact upload headers, refuses bad heads and never resurrects a deleting file", async ({
  onTestFinished,
}) => {
  const { env, db, call, objects } = setup();
  const upload = await call("create_upload", {
    name: "test.bin",
    size_bytes: 3,
    mime_type: "application/octet-stream",
  });
  const url = new URL(upload.upload_url);
  expect(url.searchParams.get("X-Amz-SignedHeaders")).toBe(
    "content-length;content-type;host;if-none-match",
  );
  expect(url.searchParams.get("X-Amz-Expires")).toBe("300");
  vi.stubEnv("R2_BUCKET_NAME", "mcp-hub-files");
  vi.stubEnv("R2_UPLOAD_ORIGIN", url.origin);
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  expect(validateR2(url.href).href).toBe(url.href);
  for (const raw of [
    url.href.replace("https:", "http:"),
    url.href.replace(url.host, "example.org"),
    url.href.replace("/f/", "/f/../"),
    url.href.replace(url.host, url.host + ":443"),
  ])
    expect(() => validateR2(raw)).toThrow();
  const key = db.prepare("SELECT object_key FROM files").get()
    ?.object_key as string;
  objects.set(key, new Uint8Array(4));
  await expect(complete(env, upload.file_id)).rejects.toThrow();
  objects.set(key, new Uint8Array(3));
  expect((await complete(env, upload.file_id)).changed).toBe(true);
  expect((await complete(env, upload.file_id)).changed).toBe(false);
  await call("delete_file", { file_id: upload.file_id });
  await expect(complete(env, upload.file_id)).rejects.toThrow();
  db.exec("UPDATE files SET upload_until=0");
  vi.spyOn(policy, "services", "get").mockReturnValue({
    files: { enabled: false },
  });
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
  vi.spyOn(policy, "upstreams", "get").mockReturnValue({ r2: false });
  expect((await call("put_file", { name: "x", content: "test" })).code).toBe(
    "MAINTENANCE",
  );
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
it("enforces vault collection, depth, ownership and export byte limits", () => {
  const v = new MediaVault(),
    img = { mime: "image/png", bytes: new Uint8Array([97]) };
  const h = v.add(img);
  expect(() => new MediaVault().export(h)).toThrow();
  expect(() =>
    v.export(Array.from({ length: 33 }).reduce((a) => [a], h as unknown)),
  ).toThrow();
  for (let i = 1; i < 16; i++) v.add(img);
  expect(() => v.add(img)).toThrow();
  const other = new MediaVault(),
    large = other.add({ ...img, bytes: new Uint8Array(2097153) });
  expect(() => other.export(large)).toThrow();
  expect(() => other.add({ ...img, bytes: new Uint8Array(2097152) })).toThrow();
  const count = new MediaVault();
  expect(() =>
    count.export(Array.from({ length: 9 }, () => count.add(img))),
  ).toThrow();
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
  expect(
    db
      .prepare("SELECT status FROM usage_events WHERE model_or_op='class_b'")
      .get()?.status,
  ).toBe("ok");
});
