import { fixture } from "./db";
import type { RuntimeDevice } from "../../servers/tomato-novel/protocol/device";
import type {
  HttpTransport,
  TransportResponse,
} from "../../servers/tomato-novel/protocol/transport";
import { tomatoAccounts } from "../../gateway/adapters/tomato-account";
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
        for (const s of stmts) out.push(await s.all());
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
  const { db, DB } = fixture();
  db.prepare(
    "INSERT INTO app_accounts(slug,last_verified_at,updated_at) VALUES('tomato-novel',?,0)",
  ).run(now - 5000);
  const invokeMethod = vi.fn(async () => ({
    ok: false,
    code: "TOOL_NOT_ALLOWED",
    reason: "connect",
    safeMessage: "PRIVATE",
    retryable: false,
  }));
  const env = {
    TOMATO_DB: tdb,
    DB,
    CREDENTIAL_ENC_KEY: Buffer.alloc(32, 1).toString("base64"),
    TOMATO_RUNTIME: {
      idFromName: () => "id",
      get: () => ({
        invokeMethod,
        runAccount: async (task: () => Promise<void>) => task(),
      }),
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

it("delivers rank navigation advice through the tomato adapter", async () => {
  const { env } = makeAdapterEnv();
  const response = await callAdapter(env, "discover_catalog", { mode: "rank" });
  const { result } = await response.json<any>();
  expect(result.isError).toBe(true);
  expect(JSON.parse(result.content[0].text)).toMatchObject({
    code: "INVALID_ARGUMENTS",
    message: expect.stringMatching(/cell_id.*mode="mall"/),
  });
});

async function boundAdapter() {
  const h = makeAdapterEnv();
  const accounts = tomatoAccounts(h.env);
  const bind = () =>
    accounts.connectCookie(async () => ({
      account_id: "42",
      display_name: null,
      credentials: {},
    }));
  await bind();
  h.raw.exec(
    "INSERT INTO tomato_books(book_id,title,created_at,updated_at) VALUES('123','book',1,1)",
  );
  return { ...h, bind };
}
it("enriches the known query page before newer unknown books", async () => {
  const { env, raw, invokeMethod } = await boundAdapter();
  raw.exec(
    "UPDATE tomato_books SET title='',author='match' WHERE book_id='123'",
  );
  invokeMethod
    .mockResolvedValueOnce({
      ok: true,
      value: {
        json: {
          code: 0,
          data: {
            book_shelf_info_all: [
              { book_id: "456", modify_time: 2 },
              { book_id: "123", modify_time: 1 },
            ],
          },
        },
        trace: ["API-123:0"],
      },
    } as any)
    .mockResolvedValueOnce({
      ok: true,
      value: {
        json: {
          code: 0,
          data: {
            detail_list: [
              { book_id: "123", book_name: "filled", author: "match" },
            ],
          },
        },
        trace: ["API-130:0"],
      },
    } as any);
  const { result } = await (
    await callAdapter(env, "list_shelf", {
      query: "match",
      limit: 1,
      force_refresh: true,
    })
  ).json<any>();
  expect(invokeMethod).toHaveBeenCalledTimes(2);
  expect((invokeMethod.mock.calls as any)[1][0].args).toEqual([
    "enrich",
    { books: [{ book_id: "123", item_id: "0" }] },
  ]);
  expect(result.structuredContent).toMatchObject({
    total: 1,
    items: [{ book_id: "123", title: "filled" }],
  });
  expect(result._meta["dev.isok/tomato"].extra.enrich).toBe("ok");
});
it("limits shelf enrichment, records partial refresh and preserves a warm mirror", async () => {
  const { env, invokeMethod } = await boundAdapter();
  const { Telemetry } = await import("../../gateway/observability/telemetry");
  const telemetry = new Telemetry();
  env.trace = { trace_id: "t", call_id: "c", telemetry };
  const stub = env.TOMATO_RUNTIME!.get(env.TOMATO_RUNTIME!.idFromName("id"));
  const write = vi.fn((stub as any).runAccount);
  (env.TOMATO_RUNTIME as any).get = () => ({ ...stub, runAccount: write });
  const books = Array.from({ length: 80 }, (_, i) => ({
    book_id: String(1000 + i),
    modify_time: i,
  }));
  const main = {
    ok: true,
    value: {
      json: { code: 0, data: { book_shelf_info_all: books } },
      trace: ["API-123:0"],
    },
    doTelemetry: {
      duration_ms: 30,
      lanes: [],
      phases: [{ stage: "session", offset_ms: 1, duration_ms: 2 }],
    },
  };
  invokeMethod
    .mockResolvedValueOnce(main as any)
    .mockResolvedValueOnce({
      ok: true,
      value: {
        json: {
          code: 0,
          data: {
            detail_list: [
              { book_id: "1079", book_name: "sample", author: "a" },
            ],
          },
        },
        trace: ["API-130:0"],
      },
    } as any);
  const call = async (args: object) =>
    ((await (await callAdapter(env, "list_shelf", { ...args })).json()) as any)
      .result;
  const cold = await call({ limit: 30 });
  expect(cold._meta["dev.isok/tomato"]).toMatchObject({
    refresh_attempted: true,
    refreshed: true,
    extra: { enrich: "partial" },
    upstream_trace: ["API-123:0", "API-130:0"],
  });
  expect(write).toHaveBeenCalledTimes(1);
  expect(invokeMethod).toHaveBeenCalledTimes(2);
  const requested = (invokeMethod.mock.calls as any)[1][0].args[1].books;
  expect(requested).toHaveLength(20);
  expect(requested[0].book_id).toBe("1079");
  expect(telemetry.spans.map((s) => s.stage)).toEqual(
    expect.arrayContaining([
      "tomato.rpc",
      "tomato.rpc.residual",
      "tomato.do.residual",
      "tomato.session",
    ]),
  );
  expect(JSON.stringify(telemetry.spans)).not.toMatch(
    /sample|1079|cookie|secret/i,
  );
  const warm = await call({ query: "absent" });
  expect(warm.structuredContent).toMatchObject({
    total: 0,
    search_scope: expect.stringMatching(/\S/),
  });
  expect(warm._meta["dev.isok/tomato"].refresh_attempted).toBe(false);
  invokeMethod.mockResolvedValueOnce(main as any);
  const empty = await call({ query: "absent", force_refresh: true });
  expect(invokeMethod).toHaveBeenCalledTimes(3);
  expect(empty._meta["dev.isok/tomato"].extra.enrich).toBe("skipped");
  expect(empty.structuredContent.search_scope).toEqual(
    warm.structuredContent.search_scope,
  );
  invokeMethod
    .mockResolvedValueOnce(main as any)
    .mockResolvedValueOnce({
      ok: false,
      code: "TIMEOUT",
      trace: ["API-130:timeout"],
    } as any);
  const partial = await call({ force_refresh: true });
  expect(partial._meta["dev.isok/tomato"]).toMatchObject({
    refreshed: true,
    extra: { enrich: "failed" },
    upstream_trace: ["API-123:0", "API-130:timeout"],
  });
  invokeMethod.mockResolvedValueOnce({
    ok: false,
    code: "TIMEOUT",
    trace: ["API-123:timeout"],
  } as any);
  expect(
    (await call({ force_refresh: true }))._meta["dev.isok/tomato"],
  ).toMatchObject({
    refresh_attempted: true,
    refreshed: false,
    extra: { preserved: true },
  });
});
it.each([99, 100, 101])(
  "binding isolation replaces old paragraph progress with chapter summary at %i",
  async (ts) => {
    const { raw, env, invokeMethod } = await boundAdapter();
    raw.exec(
      "INSERT INTO tomato_progress(book_id,item_id,paragraph_id,paragraph_offset,read_timestamp_ms,source,synced_at) VALUES('123','456','7',8,100,'local_write',1)",
    );
    invokeMethod.mockResolvedValue({
      ok: true,
      value: {
        list: [{ book_id: "123", item_id: "456", read_timestamp_ms: ts }],
        trace: [],
      },
    } as any);
    for (const force_refresh of [true, true, false]) {
      const { result } = (await (
        await callAdapter(env, "get_progress", { force_refresh })
      ).json()) as any;
      expect(result.structuredContent.items).toMatchObject([
        {
          book_id: "123",
          precision: "chapter",
          paragraph_id: null,
          paragraph_offset: 0,
          read_timestamp_ms: ts,
        },
      ]);
    }
    expect(
      raw.prepare("SELECT source FROM tomato_progress").get()?.source,
    ).toBe("upstream");
  },
);
it("binding isolation replaces older-generation progress on upload but retains same-generation precision", async () => {
  const { raw, env, invokeMethod } = await boundAdapter();
  raw.exec(
    "INSERT INTO tomato_progress(book_id,item_id,chapter_title,chapter_order,read_timestamp_ms,source,synced_at) VALUES('123','456','old',7,1800000000000,'upstream',1)",
  );
  const args = {
    book_id: "123",
    item_id: "456",
    paragraph_id: 3,
    paragraph_offset: 2,
    read_timestamp_ms: 1700000000000,
  };
  invokeMethod.mockResolvedValueOnce({ ok: true, value: { trace: [] } } as any);
  const { result } = (await (
    await callAdapter(env, "put_progress", args)
  ).json()) as any;
  expect(result.isError).not.toBe(true);
  expect(raw.prepare("SELECT * FROM tomato_progress").get()).toMatchObject({
    chapter_order: null,
    chapter_title: "",
    paragraph_id: "3",
    paragraph_offset: 2,
    read_timestamp_ms: args.read_timestamp_ms,
  });
  invokeMethod.mockResolvedValueOnce({
    ok: true,
    value: {
      list: [
        {
          book_id: "123",
          item_id: "456",
          read_timestamp_ms: args.read_timestamp_ms,
        },
      ],
      trace: [],
    },
  } as any);
  const refreshed = (await (
    await callAdapter(env, "get_progress", { force_refresh: true })
  ).json()) as any;
  expect(refreshed.result.structuredContent.items[0]).toMatchObject({
    precision: "paragraph",
    paragraph_id: 3,
    paragraph_offset: 2,
  });
});
it("binding isolation clears group and shelf times on re-add", async () => {
  const { raw, env, invokeMethod } = await boundAdapter();
  raw.exec(
    "INSERT INTO tomato_shelf(book_id,group_id,group_name,add_shelf_time,last_operate_time,synced_at) VALUES('123','7','old',4,5,1)",
  );
  invokeMethod.mockResolvedValue({ ok: true, value: { trace: [] } } as any);
  const { result } = (await (
    await callAdapter(env, "update_shelf", { action: "add", book_ids: ["123"] })
  ).json()) as any;
  expect(result.isError).not.toBe(true);
  expect(raw.prepare("SELECT * FROM tomato_shelf").get()).toMatchObject({
    group_id: "",
    group_name: "",
    add_shelf_time: 0,
    last_operate_time: 0,
    in_shelf: 1,
  });
});
it.each(["get_progress", "list_shelf"])(
  "binding isolation discards late %s after same-account rebind",
  async (tool) => {
    const { raw, env, invokeMethod, bind } = await boundAdapter();
    invokeMethod.mockImplementationOnce(async () => {
      // Rebind after dispatch, before the previous request hands its result to storage.
      await bind();
      const row = { book_id: "999", item_id: "456", read_timestamp_ms: 101 };
      return {
        ok: true,
        value: {
          trace: [],
          list: [row],
          json: { code: 0, data: { book_shelf_info_all: [row] } },
        },
      } as any;
    });
    const pending = callAdapter(env, tool, {
      force_refresh: true,
      ...(tool === "list_shelf" ? { enrich: false } : {}),
    });
    const { result } = (await (await pending).json()) as any;
    expect((await tomatoAccounts(env).binding()).epoch).toBe(2);
    expect(
      raw
        .prepare(
          "SELECT shelf_fetched_at,progress_fetched_at FROM tomato_app_state",
        )
        .get(),
    ).toEqual({ shelf_fetched_at: null, progress_fetched_at: null });
    expect(
      raw.prepare("SELECT book_id FROM tomato_books WHERE book_id='999'").get(),
    ).toBeUndefined();
    expect(result.isError).toBe(true);
  },
);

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
  const { invokeMethod, env } = await boundAdapter();
  const mark_id = remoteMarkLocalId("12", "34");
  invokeMethod.mockResolvedValueOnce({
    ok: true,
    value: {
      json: {
        code: 0,
        data: {
          bookmark_data: [{ book_id: "12", bookmark_id: "34", item_id: "56" }],
          has_more: false,
        },
      },
      trace: [],
    },
  } as any);
  const synced = await callAdapter(env, "list_marks", {
    view: "items",
    origin: "remote",
    book_id: "12",
    force_refresh: true,
  });
  expect(
    ((await synced.json()) as any).result.structuredContent.items[0].id,
  ).toBe(mark_id);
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

it("reports safe read failures without disclosing credentials or suggesting write recovery", async () => {
  const { env, invokeMethod, raw } = makeAdapterEnv();
  try {
    for (const safeMessage of ["章节索引不存在", "Cookie: marker=demo"]) {
      invokeMethod.mockResolvedValueOnce({ok:false, code:"REQUEST_FAILED", reason:"", safeMessage, retryable:false});
      const response = await callAdapter(env,"list_community",{kind:"praise_status",book_id:"7422707296066604094"});
      const text = await response.text();
      if (safeMessage === "章节索引不存在") expect(text).toContain(safeMessage);
      expect(text).not.toMatch(/marker|核对目标状态/);
    }
  } finally { raw.close(); }
});
it("reads top-level praise status even at zero and keeps rejection evidence out of user text", async () => {
  const { env, invokeMethod, raw } = makeAdapterEnv();
  try {
    const args = { kind: "praise_status", book_id: "7422707296066604094" };
    invokeMethod.mockResolvedValueOnce({
      ok: true,
      value: {
        json: {
          code: 0,
          enable_praise: true,
          praise_total_num: 0,
          author_id: "private-marker",
        },
        trace: ["API-178:0"],
      },
    } as any);
    const first = await (await callAdapter(env, "list_community", args)).json();
    expect(first).toMatchObject({
      result: {
        structuredContent: {
          praise: { enabled: true, total: 0 },
          returned: 1,
          has_more: false,
        },
      },
    });
    expect(JSON.stringify(first)).not.toContain("private-marker");
    invokeMethod.mockResolvedValueOnce({
      ok: false,
      code: "REQUEST_FAILED",
      safeMessage: "private-marker",
      trace: ["API-178:101021"],
      retryable: false,
    } as any);
    const rejected = await (
      await callAdapter(env, "list_community", {
        ...args,
        book_id: "7098235271900037133",
      })
    ).json();
    expect(rejected).toMatchObject({
      result: {
        isError: true,
        _meta: { "dev.isok/tomato": { upstream_trace: ["API-178:101021"] } },
      },
    });
    expect(JSON.stringify(rejected)).not.toContain("private-marker");
  } finally {
    raw.close();
  }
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

it("engine bookView short_url skips share lookup when a valid wap url is given and community bodies carry cursor", async () => {
  const dev: RuntimeDevice = {
    device_id: "7123456789012345678",
    install_id: "8123456789012345678",
    cdid: "11111111-2222-3333-4444-555555555555",
    openudid: "0123456789abcdef",
    device_type: "25053RT47C",
    device_brand: "Redmi",
    os_api: "36",
    os_version: "16",
    resolution: "1280*2620",
    dpi: "520",
    version_code: "72432",
    version_name: "7.2.4.32",
    channel: "xiaomi_1967_64",
    keyBytes: new Uint8Array(16).fill(7),
    keyver: 3,
  };
  const jsonRes = (body: unknown): TransportResponse => {
    const text = JSON.stringify(body);
    const headers = new Headers({ "content-type": "application/json" });
    return {
      status: 200,
      headers,
      setCookies: [],
      body: new TextEncoder().encode(text),
      json: () => JSON.parse(text),
      text: () => text,
    };
  };
  const calls: { url: URL; bodyText: string }[] = [];
  const transport: HttpTransport = {
    async send(req) {
      const url = new URL(req.url);
      calls.push({
        url,
        bodyText: req.body ? new TextDecoder().decode(req.body) : "",
      });
      if (url.pathname === "/reading/user/share/info/v")
        return jsonRes({
          code: 0,
          data: {
            share_url: "https://changdunovel.com/wap/share-v2.html?book_id=123",
          },
        });
      if (url.pathname === "/reading/user/share/short_url/")
        return jsonRes({ code: 0, data: "https://changdunovel.com/t/AbCd/" });
      return jsonRes({ code: 0, data: {} });
    },
  };
  const engine = new TomatoProtocolEngine(
    { transport, getDevice: async () => dev },
    AbortSignal.timeout(5000),
  );

  const wapUrl =
    "https://changdunovel.com/wap/share-v2.html?book_id=7422707296066000099";
  const su = await engine.pub.bookView("short_url", {
    url: wapUrl,
    limit: 15,
    offset: 0,
  });
  expect(su.data.short_url).toContain("changdunovel.com/t/");
  expect(calls.map((c) => c.url.pathname)).toEqual([
    "/reading/user/share/short_url/",
  ]);
  expect(calls[0]!.url.searchParams.get("target")).toBe(wapUrl);

  calls.length = 0;
  await engine.pub.bookView("short_url", {
    book_id: "7422707296066000099",
    limit: 15,
    offset: 0,
  });
  expect(calls.map((c) => c.url.pathname)).toEqual([
    "/reading/user/share/info/v",
    "/reading/user/share/short_url/",
  ]);

  calls.length = 0;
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
  expect(calls.map((c) => JSON.parse(c.bodyText).cursor)).toEqual([
    "CURSOR-A",
    "CURSOR-B",
    "CURSOR-C",
  ]);
});
