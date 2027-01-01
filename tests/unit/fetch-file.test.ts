import { it, expect, vi, afterEach } from "vitest";
import { fixture } from "./db";
import {
  ready,
  issue,
  fetchFile,
  cleanFiles,
  complete,
} from "../../gateway/policy/files";
import type { Env } from "../../gateway/env";
import { LocalRejection } from "../../shared/failure";
const url = "https://source.example.com/SECRET?token=PRIVATE",
  part = 5242880;
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
function setup() {
  const { db, DB } = fixture();
  const sizes: number[] = [];
  const multipart = {
    uploadPart: vi.fn(async (partNumber: number, b: Uint8Array) => {
      sizes.push(b.length);
      return { partNumber, etag: "part" };
    }),
    abort: vi.fn(async () => {}),
    complete: vi.fn(async () => ({
      size: sizes.reduce((a, b) => a + b, 0),
      etag: "ok",
    })),
  };
  const bucket = {
    createMultipartUpload: vi.fn(async () => multipart),
    put: vi.fn(async (_key: string, b: Uint8Array) => ({
      size: b.length,
      etag: "ok",
    })),
    delete: vi.fn(async () => {}),
  };
  const env = { DB, FILES: bucket } as unknown as Env;
  const net = vi.fn(
    async (_url: URL, _init: RequestInit) => new Response("data"),
  );
  vi.stubGlobal("fetch", net);
  const controller = new AbortController();
  const run = (input = {}) =>
    fetchFile(env, { url, ...input }, controller.signal);
  const row = () =>
    db.prepare("SELECT * FROM files ORDER BY created_at DESC LIMIT 1").get();
  return { run, env, db, bucket, net, row, multipart, sizes, controller };
}
it("rejects missing file targets before any persistent write", async () => {
  const { env } = setup();
  for (const op of [
    ready(env, "missing"),
    complete(env, "missing"),
    issue(env, "missing", 60),
  ])
    await expect(op).rejects.toBeInstanceOf(LocalRejection);
});
function stream(size: number) {
  const chunk = new Uint8Array(65537);
  return new Response(
    new ReadableStream({
      pull(c) {
        if (!size) return c.close();
        const length = Math.min(chunk.length, size);
        c.enqueue(chunk.subarray(0, length));
        size -= length;
      },
    }),
  );
}
it.each([part - 1, part, part + 1, 10 * part - 1, 10 * part, 10 * part + 1])(
  "bounds actual bytes and charges once at %i",
  async (size) => {
    const { run, net, bucket, db, sizes, row, multipart } = setup();
    net.mockResolvedValueOnce(stream(size));
    if (size > part * 10) {
      await expect(run()).rejects.toMatchObject({ code: "LIMIT_EXCEEDED" });
      expect(multipart.abort).toHaveBeenCalledOnce();
      expect(row()).toBeUndefined();
      return;
    }
    expect((await run()).file).toMatchObject({
      size_bytes: size,
      name: "download.bin",
    });
    expect(row()).toMatchObject({
      state: "ready",
      max_bytes: size,
      upload_until: 0,
    });
    if (size <= part)
      expect(bucket.put).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(Uint8Array),
        expect.objectContaining({ onlyIf: { etagDoesNotMatch: "*" } }),
      );
    else
      expect(sizes).toEqual(
        Array.from({ length: Math.ceil(size / part) }, (_, i) =>
          Math.min(part, size - i * part),
        ),
      );
    expect(db.prepare("SELECT * FROM usage_events").all()).toEqual([]);
  },
);
it("validates the destination before I/O and on redirects", async () => {
  const { net, run, row } = setup();
  for (const target of [
    "http://a.com",
    "https://x:y@a.com",
    "https://a.com:444",
    "https://127.0.0.1",
    "https://[::1]",
    "https://localhost",
    "https://a..com",
    "https://a-.com",
    "https://a.internal",
    "https://isok.dev",
    "https://dl.isok.dev",
    "https://x.workers.dev",
    "https://x.r2.cloudflarestorage.com",
    "https://metadata.goog",
  ]) {
    await expect(run({ url: target })).rejects.toBeInstanceOf(LocalRejection);
    expect(net).not.toHaveBeenCalled();
    const cancel = vi.fn();
    net.mockResolvedValueOnce(
      new Response(new ReadableStream({ cancel }), {
        status: 302,
        headers: { location: target },
      }),
    );
    await expect(run()).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
    expect(cancel).toHaveBeenCalledOnce();
    expect(net).toHaveBeenCalledOnce();
    net.mockClear();
    expect(row()).toBeUndefined();
  }
});
it("uses clean GETs, follows three redirects and closes the fourth", async () => {
  const { net, run } = setup();
  const cancel = vi.fn();
  const redirect = () =>
    new Response(new ReadableStream({ cancel }), {
      status: 307,
      headers: { location: "/next" },
    });
  for (let i = 0; i < 3; i++) net.mockResolvedValueOnce(redirect());
  await run();
  expect(net).toHaveBeenCalledTimes(4);
  for (const [, init] of net.mock.calls) {
    expect(init).toMatchObject({
      method: "GET",
      redirect: "manual",
      signal: expect.any(AbortSignal),
    });
    expect(Object.fromEntries(new Headers(init.headers))).toEqual({
      "user-agent": "mcp-hub-files/1.0",
      "accept-encoding": "identity",
    });
  }
  net.mockImplementation(async () => redirect());
  await expect(run()).rejects.toMatchObject({ code: "REQUEST_FAILED" });
  expect(cancel).toHaveBeenCalledTimes(7);
  expect(net).toHaveBeenCalledTimes(8);
});
it("checks magic across chunks independently of the disposition name", async () => {
  const { net, run, bucket } = setup();
  const pdf = () =>
    new Response(
      new ReadableStream({
        start(c) {
          for (const s of ["%P", "DF-"]) c.enqueue(new TextEncoder().encode(s));
          c.close();
        },
      }),
      {
        headers: {
          "Content-Disposition": "attachment; filename=report.txt",
          "Content-Type": "text/plain",
        },
      },
    );
  net.mockResolvedValueOnce(pdf()).mockResolvedValueOnce(pdf());
  await expect(run({ mime_type: "text/plain" })).rejects.toMatchObject({
    code: "INVALID_ARGUMENTS",
  });
  expect(bucket.put).not.toHaveBeenCalled();
  expect((await run()).file).toMatchObject({
    name: "report.txt",
    mime_type: "application/pdf",
  });
});
it.each([
  ["attachment; filename=plain.txt", "plain.txt"],
  ['attachment; filename="a;b.txt"', "a;b.txt"],
  ["attachment; filename=a.txt; FILENAME*=UTF-8'zh'%E4%B9%A6.md", "书.md"],
  ["attachment; filename*=utf-8''%FF; filename=safe.txt", "download.bin"],
  ["attachment; filename*=utf-8''%C0", "download.bin"],
  ["attachment; filename*=utf-8''%xx", "download.bin"],
  ["attachment; filename*=utf-8''..%2Fbad", "download.bin"],
  ["attachment; filename*=utf-8''%00a", "download.bin"],
  ["attachment; filename*=utf-8''%E2%80%AEa", "download.bin"],
  ["attachment; filename*=utf-8''" + "%E4%B9%A6".repeat(61), "download.bin"],
  ["attachment; filename=../bad", "download.bin"],
  ['attachment; filename="a\\b"', "download.bin"],
  ["attachment; filename=a; filename=b", "download.bin"],
  ["attachment; filename=picture.jpg", "picture.jpg"],
  ["inline", "download.bin"],
])(
  "selects safe disposition names without changing media type: %s",
  async (value, expected) => {
    const { net, run } = setup();
    const response = () =>
      new Response(new Uint8Array([0, 1]), {
        headers: { "Content-Disposition": value },
      });
    net.mockResolvedValueOnce(response()).mockResolvedValueOnce(response());
    expect(
      (
        await run({
          url: "https://source.example.com/private.jpg?filename=another.png",
        })
      ).file,
    ).toMatchObject({ name: expected, mime_type: "application/octet-stream" });
    expect((await run({ name: "explicit.bin" })).file.name).toBe(
      "explicit.bin",
    );
  },
);
it.each([true, false])(
  "requires multipart abort as well as pending cleanup before reporting no write (%s)",
  async (clean) => {
    const { run, net, multipart, row, bucket } = setup();
    const response = stream(part + 1);
    response.headers.set("content-length", String(part + 2));
    net.mockResolvedValueOnce(response);
    if (!clean) multipart.abort.mockRejectedValueOnce(Error("failed"));
    const failure = await run().catch((e) => e);
    expect(failure.code).toBe("INVALID_RESPONSE");
    expect(failure instanceof LocalRejection).toBe(clean);
    expect(multipart.uploadPart).toHaveBeenCalledOnce();
    expect(multipart.abort).toHaveBeenCalledOnce();
    expect(bucket.delete).toHaveBeenCalledOnce();
    expect(row()).toBeUndefined();
  },
);
it("closes rejected responses and rejects inaccurate lengths", async () => {
  const { run, net, bucket } = setup();
  for (const status of [206, 302, 404, 410, 429, 500, 200]) {
    const cancel = vi.fn();
    net.mockResolvedValueOnce(
      new Response(new ReadableStream({ cancel }), {
        status,
        headers: { "Content-Encoding": "gzip" },
      }),
    );
    if ([206, 404, 410, 429, 200].includes(status))
      await expect(run()).rejects.toBeInstanceOf(LocalRejection);
    else await expect(run()).rejects.toThrow();
    expect(cancel).toHaveBeenCalledOnce();
  }
  for (const length of ["1", "5", "52428801", "bad"]) {
    net.mockResolvedValueOnce(
      new Response("abc", { headers: { "content-length": length } }),
    );
    await expect(run()).rejects.toBeInstanceOf(LocalRejection);
  }
  net.mockResolvedValueOnce(stream(0));
  await expect(run()).rejects.toThrow();
  expect(bucket.put).not.toHaveBeenCalled();
});
it("reserves remaining capacity atomically then shrinks and respects slot count", async () => {
  const { run, net, db } = setup();
  db.exec(
    `WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<103) INSERT INTO files SELECT i,i,'x','text/plain','text','files','deleting',104857600,1,'tag',1,2,0 FROM n;UPDATE files SET max_bytes=max_bytes-62914560-8 WHERE id='1'`,
  );
  const results = await Promise.allSettled([run(), run()]);
  expect(results.filter((x) => x.status === "fulfilled")).toHaveLength(1);
  expect(net).toHaveBeenCalledOnce();
  await run();
  await expect(run()).rejects.toBeInstanceOf(LocalRejection);
  db.exec(
    `DELETE FROM files;WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<2000) INSERT INTO files SELECT i,i,'x','text/plain','text','files','pending',1,1,'tag',1,2,0 FROM n`,
  );
  await expect(run()).rejects.toBeInstanceOf(LocalRejection);
  expect(net).toHaveBeenCalledTimes(2);
});
it("claims two slots before I/O and releases them on cancellation", async () => {
  const { run, net, controller, db } = setup();
  const cancel = vi.fn();
  net.mockImplementation(
    async () => new Response(new ReadableStream({ cancel })),
  );
  const pending = Promise.allSettled([run(), run()]);
  await expect(run()).rejects.toMatchObject({ code: "BUSY" });
  expect(db.prepare("SELECT count(*) n FROM files").get()?.n).toBe(2);
  controller.abort();
  await pending;
  expect(net).toHaveBeenCalledTimes(2);
  expect(cancel).toHaveBeenCalledTimes(2);
  await setup().run();
});
it("keeps an unknown commit indexed until cleanup; external completion cannot publish it", async () => {
  const { run, bucket, db, row, env } = setup();
  bucket.put.mockRejectedValueOnce(Error("lost"));
  await expect(run()).rejects.not.toBeInstanceOf(LocalRejection);
  expect(row()?.state).toBe("pending");
  await expect(complete(env, String(row()?.id))).rejects.toThrow();
  db.exec("UPDATE files SET created_at=1");
  await cleanFiles(env);
  expect(row()).toBeUndefined();
});
it("aborts failed parts; retains deleting rows when object deletion fails", async () => {
  const { run, bucket, net, multipart, env, row } = setup();
  net.mockResolvedValueOnce(stream(part + 1));
  multipart.uploadPart.mockRejectedValueOnce(Error());
  bucket.delete.mockRejectedValueOnce(Error());
  await expect(run()).rejects.toThrow();
  expect(multipart.abort).toHaveBeenCalledOnce();
  expect(row()?.state).toBe("deleting");
  await cleanFiles(env);
  expect(row()).toBeUndefined();
});
it.each(["uploadPart", "complete"] as const)(
  "stops publication when cancelled during %s",
  async (phase) => {
    const { run, net, multipart, controller, row, bucket } = setup();
    net.mockResolvedValueOnce(stream(part + 1));
    if (phase === "uploadPart")
      multipart.uploadPart.mockImplementationOnce(async () => {
        controller.abort();
        return { partNumber: 1, etag: "x" };
      });
    else
      multipart.complete.mockImplementationOnce(async () => {
        controller.abort();
        return { size: part + 1, etag: "x" };
      });
    await expect(run()).rejects.toMatchObject({ code: "INTERRUPTED" });
    expect(row()).toBeUndefined();
    expect(bucket.delete).toHaveBeenCalledOnce();
    expect(multipart.abort).toHaveBeenCalledTimes(phase === "complete" ? 0 : 1);
  },
);
it("does not delete ready after a lost publish reply", async () => {
  const { env, run, bucket, row } = setup();
  const prepare = env.DB.prepare.bind(env.DB);
  vi.spyOn(env.DB, "prepare").mockImplementation((sql) => {
    const stmt = prepare(sql);
    if (sql.startsWith("UPDATE files SET name=")) {
      const bind = stmt.bind;
      stmt.bind = (...args) => {
        const q = bind(...args);
        const first = q.first;
        q.first = async () => {
          await first();
          throw Error("lost");
        };
        return q;
      };
    }
    return stmt;
  });
  await expect(run()).rejects.toThrow();
  expect(row()?.state).toBe("ready");
  expect(bucket.delete).not.toHaveBeenCalled();
});
