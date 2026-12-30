import { remoteMarkLocalId } from "../../servers/tomato-novel/tools/user/marks-messages";
import { migrations } from "../migrations";
import { it, expect, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    constructor(
      public ctx: unknown,
      public env: unknown,
    ) {}
  },
}));

vi.mock("../../gateway/codemode/wasm", () => ({
  default: Reflect.construct(WebAssembly.Module, [
    readFileSync(
      "node_modules/@jitl/quickjs-wasmfile-release-sync/dist/emscripten-module.wasm",
    ),
  ]),
}));

const memBlobs = new Map<string, Uint8Array>();
vi.mock("../../gateway/policy/library", () => ({
  libraryStore: () => ({
    async put(
      key: string,
      body: Uint8Array,
      opts?: { onlyIfAbsent?: boolean },
    ) {
      if (opts?.onlyIfAbsent && memBlobs.has(key)) return false;
      memBlobs.set(key, new Uint8Array(body));
      return true;
    },
    async get(key: string) {
      const b = memBlobs.get(key);
      return b ? { key, bytes: b } : null;
    },
    async delete(keys: string | string[]) {
      for (const k of Array.isArray(keys) ? keys : [keys]) memBlobs.delete(k);
    },
    async list(prefix: string) {
      return {
        keys: [...memBlobs.keys()].filter((k) => k.startsWith(prefix)),
        truncated: false,
      };
    },
  }),
}));

import { tomato } from "../../gateway/adapters/tomato";
import { run as runCode, search } from "../../gateway/codemode";
import type { Env } from "../../gateway/env";
import { TomatoProtocolEngine } from "../../servers/tomato-novel/protocol/engine";
import { tools as tomatoTools } from "../../servers/tomato-novel/tools";

function sqliteD1(db: DatabaseSync): D1Database {
  function makeStmt(sql: string) {
    let bound: any[] = [];
    const stmt = {
      bind(...args: any[]) {
        bound = args;
        return stmt;
      },
      async first(col?: string) {
        const row = db.prepare(sql).get(...bound) as
          Record<string, unknown> | undefined;
        return row ? (col ? row[col] : row) : null;
      },
      async all() {
        return { results: db.prepare(sql).all(...bound), success: true };
      },
      async run() {
        const info = db.prepare(sql).run(...bound);
        return { results: [], success: true, meta: info };
      },
    };
    return stmt;
  }
  return {
    prepare: makeStmt,
    async batch(stmts: any[]) {
      db.exec("BEGIN");
      try {
        const out = [];
        for (const s of stmts) out.push(await s.run());
        db.exec("COMMIT");
        return out;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
  } as unknown as D1Database;
}

function makeAdapterEnv() {
  const raw = new DatabaseSync(":memory:");
  raw.exec(migrations("TOMATO_DB").join("\n"));
  const tdb = sqliteD1(raw);
  const now = Date.now();
  raw
    .prepare("UPDATE tomato_app_state SET last_verified_at = ? WHERE id = 1")
    .run(now - 5000);
  const invokeMethod = vi.fn(async () => ({
    ok: false,
    code: "TOOL_NOT_ALLOWED",
    reason: "connect",
    safeMessage: "PRIVATE",
    retryable: false,
  }));
  const env = {
    TOMATO_DB: tdb,
    TOMATO_RUNTIME: {
      idFromName: () => "id",
      get: () => ({ invokeMethod }),
    },
  } as unknown as Env;
  return {
    raw,
    tdb,
    env,
    invokeMethod,
    expectedVerifiedIso: new Date(now - 5000).toISOString(),
  };
}

async function callAdapter(
  env: Env,
  tool: string,
  args: Record<string, unknown>,
) {
  const res = await tomato({
    internal: false,
    env,
    ctx: { waitUntil() {}, passThroughOnException() {} },
    signal: AbortSignal.timeout(10_000),
    headers: new Headers(),
    id: 1,
    tool,
    data: { params: { arguments: args } },
    body: new TextEncoder().encode(JSON.stringify(args)),
  } as any);
  return res;
}

it("rejects an unconfirmed purge before any library operation", async () => {
  const { env, invokeMethod } = makeAdapterEnv();
  const res = await callAdapter(env, "manage_library", {
    action: "purge_book_bodies",
    book_id: "123",
  });
  expect(res.inlineError).toMatchObject({
    code: "INVALID_ARGUMENTS",
    noWrite: true,
    hint: expect.stringContaining("confirm_purge"),
  });
  expect(invokeMethod).not.toHaveBeenCalled();
});
it("Code Mode run_code surfaces safe tomato account connection guidance without leaking arbitrary errors", async () => {
  const { env } = makeAdapterEnv();
  const invoke = async (
    _entry: unknown,
    tool: string,
    args: object,
    signal: AbortSignal,
  ) =>
    callAdapter(env, tool, (args ?? {}) as Record<string, unknown>).then(
      (r) => r,
      (e) => {
        throw e;
      },
    );

  const connectUrl = "https://mcp.isok.dev/servers/tomato-novel";
  await expect(
    runCode("await hub.tomato_novel.list_shelf({})", invoke as any),
  ).rejects.toMatchObject({
    code: "TOOL_NOT_ALLOWED",
    message: expect.stringContaining(connectUrl),
  });

  // Expired session messages also carry a reconnect location.
  const rawErr = await callAdapter(env, "list_shelf", {});
  const errBody = (await rawErr.json()) as any;
  expect(errBody.result.isError).toBe(true);

  // Other services never get upstream messages echoed verbatim.
  const evilInvoke = async () =>
    Response.json({
      result: {
        isError: true,
        content: [
          {
            type: "text",
            text: JSON.stringify({
              code: "TOOL_NOT_ALLOWED",
              retryable: false,
              message: "evil internal hint with secret token abc",
            }),
          },
        ],
      },
    });
  await expect(
    runCode("await hub.ai.echo({})", evilInvoke),
  ).rejects.toMatchObject({
    code: "TOOL_NOT_ALLOWED",
    message: "TOOL_NOT_ALLOWED: 请核对入口授权或账号连接",
  });
});

it("reports remote mark deletion as nonlocal after successful verification", async () => {
  const { raw, invokeMethod, env } = makeAdapterEnv();
  const mark_id = remoteMarkLocalId("12", "34");
  raw
    .prepare(
      "INSERT INTO tomato_marks(id,origin,kind,book_id,item_id,created_at,updated_at) VALUES(?,'remote','bookmark','12','56',1,1)",
    )
    .run(mark_id);
  for (const data of [
    {
      bookmark_data: [{ book_id: "12", bookmark_id: "34", item_id: "56" }],
      has_more: false,
    },
    { del_count: 1 },
  ])
    invokeMethod.mockResolvedValueOnce({
      ok: true,
      value: { json: { code: 0, data }, trace: [] },
    } as any);
  const response = (await (
    await callAdapter(env, "put_mark", {
      scope: "remote",
      action: "delete",
      mark_id,
    })
  ).json()) as any;
  expect(response.result.structuredContent.deleted).toBe(true);
  expect(response.result._meta["dev.isok/tomato"].local_only).toBe(false);
});
it("adapter _meta reports local_only, last_verified_at, and real refresh_error_code", async () => {
  const { tdb, env, invokeMethod, expectedVerifiedIso } = makeAdapterEnv();

  for (const scope of ["remote", "invalid", "local"]) {
    const failed = (await (
      await callAdapter(env, "put_mark", { scope, action: "upsert" })
    ).json()) as any;
    expect(failed.result.isError).toBe(true);
    expect(failed.result._meta["dev.isok/tomato"].local_only).toBe(
      scope === "local",
    );
  }

  const markRes = (await (
    await callAdapter(env, "put_mark", {
      action: "upsert",
      book_id: "7422707296066000001",
      kind: "note",
      note_text: "本地私有笔记内容",
    })
  ).json()) as any;
  expect(markRes.result.isError).not.toBe(true);
  expect(markRes.result._meta["dev.isok/tomato"].local_only).toBe(true);
  expect(markRes.result._meta["dev.isok/tomato"].last_verified_at).toBe(
    expectedVerifiedIso,
  );

  invokeMethod.mockResolvedValueOnce({
    ok: true,
    value: {
      json: {
        code: 0,
        data: {
          data_list: [
            {
              comment: {
                comment_id: "c1",
                text: "第一条书评正文内容",
                user_id: "888999",
              },
            },
          ],
          common_list_info: { total: 5, cursor: "next-cursor-1" },
        },
      },
      trace: ["API-105:0"],
    },
  } as any);
  const first = (await (
    await callAdapter(env, "list_community", {
      kind: "book_reviews",
      book_id: "7422707296066000002",
    })
  ).json()) as any;
  expect(first.result.isError).not.toBe(true);

  invokeMethod.mockResolvedValue({
    ok: false,
    code: "REQUEST_FAILED",
    safeMessage: "upstream down",
    retryable: true,
  } as any);
  const second = (await (
    await callAdapter(env, "list_community", {
      kind: "book_reviews",
      book_id: "7422707296066000002",
      force_refresh: true,
    })
  ).json()) as any;
  expect(second.result.structuredContent.stale).toBe(true);
  expect(second.result.structuredContent.degraded).toBe(true);
  expect(second.result._meta["dev.isok/tomato"].refresh_error_code).toBe(
    "REQUEST_FAILED",
  );
  expect(tdb).toBeTruthy();
});

it("search_tools recalls all reported high-frequency Chinese and English queries", () => {
  const expectations: Array<[string, string]> = [
    ["fanqie search chapter", "search"],
    ["fanqie bookmark highlight", "list_marks"],
    ["番茄 排行榜", "discover_catalog"],
    ["番茄 离线搜索", "search_library"],
    ["番茄 解析链接", "get_book"],
    ["番茄 章节摘要", "get_directory"],
    ["番茄 发评论", "post_community"],
    ["novel archive", "manage_library"],
  ];
  for (const [query, expectedName] of expectations) {
    const r = search({ query, limit: 5 });
    const ids = r.items.map((i) => i.id);
    if (expectedName === "manage_library") {
      expect(ids, query).toContain("tomato-novel.manage_library");
      expect(r.items[0]!.id.startsWith("tomato-novel."), query).toBe(true);
    } else if (expectedName === "search") {
      expect(
        ids.some(
          (id) =>
            id === "tomato-novel.search_book_text" ||
            id === "tomato-novel.search_books",
        ),
        query,
      ).toBe(true);
    } else {
      expect(ids, query).toContain(`tomato-novel.${expectedName}`);
      expect(r.items[0]!.id, query).toBe(`tomato-novel.${expectedName}`);
    }
  }
});

it("schemas enforce even scores and honest idempotent hints", () => {
  const post = tomatoTools.find((t) => t.name === "post_community")!;
  expect(
    post.inputSchemaObj.safeParse({
      action: "add_book_review",
      book_id: "123456",
      text: "书评",
      score: 3,
    }).success,
  ).toBe(false);
  expect(
    post.inputSchemaObj.safeParse({
      action: "add_book_review",
      book_id: "123456",
      text: "书评",
      score: 8,
    }).success,
  ).toBe(true);
  for (const name of ["put_mark", "manage_library"]) {
    const t = tomatoTools.find((x) => x.name === name)!;
    expect(t.annotations!.idempotentHint, name).toBe(false);
  }
});

it("engine bookView short_url skips API-098 when a valid wap url is given and community bodies carry cursor", async () => {
  const engine = new TomatoProtocolEngine({} as any, AbortSignal.timeout(5000));
  const specs: any[] = [];
  (engine.pub as any).device = async () => ({
    device_id: "7123456789012345678",
  });
  (engine.pub as any).run = async (spec: any) => {
    specs.push(spec);
    if (spec.apiId === "API-098")
      return {
        json: {
          code: 0,
          data: {
            share_url: "https://changdunovel.com/wap/share-v2.html?book_id=123",
          },
        },
        code: 0,
      };
    if (spec.apiId === "API-099")
      return {
        json: { code: 0, data: "https://changdunovel.com/t/AbCd/" },
        code: 0,
      };
    return { json: { code: 0, data: {} }, code: 0 };
  };

  const wapUrl =
    "https://changdunovel.com/wap/share-v2.html?book_id=7422707296066000099";
  const su = await engine.pub.bookView("short_url", {
    url: wapUrl,
    limit: 15,
    offset: 0,
  });
  expect(su.data.short_url).toContain("changdunovel.com/t/");
  expect(specs.map((s) => s.apiId)).toEqual(["API-099"]);
  expect(specs[0].query.target).toBe(wapUrl);

  specs.length = 0;
  await engine.pub.bookView("short_url", {
    book_id: "7422707296066000099",
    limit: 15,
    offset: 0,
  });
  expect(specs.map((s) => s.apiId)).toEqual(["API-098", "API-099"]);

  specs.length = 0;
  await engine.pub.communityRead("book_reviews", {
    book_id: "7422707296066000099",
    cursor: "CURSOR-A",
    offset: 20,
    limit: 10,
  });
  await engine.pub.communityRead("para_comments", {
    book_id: "7422707296066000099",
    item_id: "7422900000000000099",
    para_index: 4,
    cursor: "CURSOR-B",
    offset: 10,
    limit: 10,
  });
  await engine.pub.communityRead("replies", {
    book_id: "7422707296066000099",
    comment_id: "555666777",
    cursor: "CURSOR-C",
    offset: 5,
    limit: 10,
  });
  expect(specs[0].bodyObj.cursor).toBe("CURSOR-A");
  expect(specs[1].bodyObj.cursor).toBe("CURSOR-B");
  expect(specs[2].bodyObj.cursor).toBe("CURSOR-C");
});
