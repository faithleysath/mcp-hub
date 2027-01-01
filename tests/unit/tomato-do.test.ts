import { fixture } from "./db";
import {
  tomatoAccounts,
  userSessionPorts,
} from "../../gateway/adapters/tomato-account";
import { migrations } from "../migrations";
import { limitedDb as withBindLimit } from "./limited-db";
import { it, expect, vi, beforeEach } from "vitest";
import { handleGetProgress } from "../../servers/tomato-novel/tools/user/progress";
import { handleListShelf } from "../../servers/tomato-novel/tools/user/shelf";
import { handleListMarks } from "../../servers/tomato-novel/tools/user/marks-messages";
import { readWithSnapshot } from "../../servers/tomato-novel/freshness/coordinator";
import { handleGetBook } from "../../servers/tomato-novel/tools/public/book-chapter";
import { DatabaseSync } from "node:sqlite";
import { createCipheriv } from "node:crypto";

vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    constructor(
      public ctx: unknown,
      public env: unknown,
    ) {}
  },
}));

const memObjects = new Map<string, Uint8Array>();
vi.mock("../../gateway/policy/library", () => ({
  libraryStore: () => ({
    async put(
      key: string,
      body: Uint8Array,
      opts?: { onlyIfAbsent?: boolean },
    ) {
      if (opts?.onlyIfAbsent !== false && memObjects.has(key)) return false;
      memObjects.set(key, body);
      return true;
    },
    async get(key: string) {
      const b = memObjects.get(key);
      return b ? { key, bytes: b } : null;
    },
    async delete(keys: string | string[]) {
      for (const k of Array.isArray(keys) ? keys : [keys]) memObjects.delete(k);
    },
    async list(prefix: string) {
      return {
        keys: [...memObjects.keys()].filter((k) => k.startsWith(prefix)),
        truncated: false,
      };
    },
  }),
  chapterBodyKey: (b: string, i: string, h: string) =>
    `tomato/chapters/${b}/${i}/${h}.json.gz`,
}));

import { TomatoRuntimeDO } from "../../gateway/adapters/tomato/runtime-do";
import {
  executeLaneCall,
  makePublicLane,
  executeUserLaneCall,
  type LaneRuntimePorts,
} from "../../servers/tomato-novel/protocol/lanes";
import type {
  HttpTransport,
  TransportRequest,
  TransportResponse,
} from "../../servers/tomato-novel/protocol/transport";

function d1FromSqlite(db: DatabaseSync) {
  function makeStmt(sql: string) {
    let bound: any[] = [];
    const s: any = {
      bind(...args: any[]) {
        bound = args;
        return s;
      },
      async first(col?: string) {
        const r = db.prepare(sql).get(...bound) as any;
        return r ? (col ? r[col] : r) : null;
      },
      async all() {
        return { results: db.prepare(sql).all(...bound), success: true };
      },
      async run() {
        const info = db.prepare(sql).run(...bound);
        return { results: [], success: true, meta: info };
      },
    };
    return s;
  }
  return {
    prepare: makeStmt,
    async batch(stmts: any[]) {
      db.exec("BEGIN");
      try {
        const out: any[] = [];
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

function makeDoSql(db: DatabaseSync) {
  return {
    exec(query: string, ...params: unknown[]) {
      const clean = query.trim().toUpperCase();
      const rows =
        clean.startsWith("SELECT") || clean.startsWith("PRAGMA")
          ? db.prepare(query).all(...(params as any[]))
          : (db.prepare(query).run(...(params as any[])), []);
      return { toArray: () => rows };
    },
  };
}

function trRes(
  status: number,
  bodyText: string,
  headers: Record<string, string> = {},
): TransportResponse {
  const bytes = new TextEncoder().encode(bodyText);
  const h = new Headers(headers);
  return {
    status,
    headers: h,
    setCookies: h.getSetCookie(),
    body: bytes,
    json() {
      return JSON.parse(bodyText);
    },
    text() {
      return bodyText;
    },
  };
}

const KEY_B64 = (() => {
  const master = Buffer.from("ac25c67ddd8f38c1b37a2348828e222e", "hex");
  const iv = Buffer.alloc(16, 5);
  const c = createCipheriv("aes-128-cbc", master, iv);
  return Buffer.concat([
    iv,
    c.update(Buffer.from("0123456789abcdef")),
    c.final(),
  ]).toString("base64");
})();

const CHAPTER_MARK = "秘密章节暗号句落霞与孤鹜齐飞秋水共长天一色神秘标记";

function buildFakeTransport(): HttpTransport {
  return {
    async send(req: TransportRequest): Promise<TransportResponse> {
      const u = new URL(req.url);
      const p = u.pathname;

      if (p.includes("device_register")) {
        return trRes(
          200,
          JSON.stringify({
            device_id_str: "7123456789012345678",
            install_id_str: "8123456789012345678",
          }),
        );
      }
      if (p.includes("app_alert_check"))
        return trRes(200, '{"message":"success"}');
      if (p.includes("privilege/add")) return trRes(200, '{"code":0}');
      if (p.includes("crypt/registerkey"))
        return trRes(
          200,
          JSON.stringify({ code: 0, data: { key: KEY_B64, keyver: 1 } }),
        );

      if (p.endsWith("/reader/content/v1")) {
        const html = `<p idx="0">${CHAPTER_MARK}，这是第一段足够长度的正文内容，确保通过正文解密长度门槛与校验。</p><p idx="2">第二段平静的日常描写。</p>`;
        return trRes(200, JSON.stringify({ code: 0, data: { content: html } }));
      }
      return trRes(200, '{"code":0}');
    },
  };
}

function makeHarness() {
  const doDb = new DatabaseSync(":memory:");
  const libDb = new DatabaseSync(":memory:");
  const sqlText = migrations("TOMATO_DB").join("\n");
  libDb.exec(sqlText);

  let alarm: number | null = null;
  const ctx = {
    storage: {
      sql: makeDoSql(doDb),
      async getAlarm() {
        return alarm;
      },
      async setAlarm(t: number | null) {
        alarm = t;
      },
    },
  };
  const { db, DB } = fixture();
  const env = {
    CREDENTIAL_ENC_KEY: Buffer.from(
      "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff",
      "hex",
    ).toString("base64"),
    TOMATO_DB: d1FromSqlite(libDb),
    LIBRARY: {} as R2Bucket,
    DB,
  };
  const accounts = tomatoAccounts(env as any);
  const fakeT = buildFakeTransport();
  const runtime = new TomatoRuntimeDO(
    ctx as unknown as DurableObjectState,
    env as any,
  );
  (runtime as any).transport = fakeT;
  const getAlarm = () => alarm;
  const setAlarm = (v: number | null) => {
    alarm = v;
  };
  return { runtime, env, doDb, libDb, accounts, db, ctx, getAlarm, setAlarm };
}

function scanDoTables(doDb: DatabaseSync): string {
  const tables = doDb
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
    )
    .all() as { name: string }[];
  return tables
    .map((t) => JSON.stringify(doDb.prepare(`SELECT * FROM ${t.name}`).all()))
    .join("\n");
}

function restart(h: ReturnType<typeof makeHarness>, rotate = false) {
  const env = rotate
    ? { ...h.env, CREDENTIAL_ENC_KEY: Buffer.alloc(32, 7).toString("base64") }
    : h.env;
  const runtime = new TomatoRuntimeDO(h.ctx as any, env as any);
  const transport = buildFakeTransport();
  (runtime as any).transport = transport;
  const send = vi.spyOn(transport, "send");
  return {
    runtime,
    registrations: () => send.mock.calls.filter(([r]) => r.url.includes("device_register")).length,
  };
}

it("restores a sealed device after restart without registering or disclosing its identity", async () => {
  const h = makeHarness();
  const req = {
    target: "pub" as const, method: "readChapter",
    args: ["7422707296066604094", "7777777777777777777"],
    trace: { trace_id: "t", call_id: "c" },
  };
  expect((await h.runtime.invokeMethod(req)).ok).toBe(true);
  const cold = restart(h);
  const result = await cold.runtime.invokeMethod(req);
  expect(result.ok).toBe(true);
  expect(cold.registrations()).toBe(0);
  const phases = result.doTelemetry!.phases;
  expect(phases).toContainEqual(expect.objectContaining({ stage: "device.lookup", memory_hit: false }));
  expect(phases).toContainEqual(expect.objectContaining({ stage: "device.restore", duration_ms: expect.any(Number) }));
  expect(phases.map(p => p.stage)).not.toContain("device.register");
  const dev = await (cold.runtime as any).getDevice("j3", AbortSignal.timeout(5000));
  const evidence = scanDoTables(h.doDb) + JSON.stringify(result.doTelemetry);
  for (const needle of [dev.device_id, dev.install_id, dev.cdid, dev.openudid, dev.clientudid,
    JSON.stringify(Array.from(dev.keyBytes)), "0123456789abcdef", KEY_B64, "keyBytes", "install_id"])
    expect(evidence).not.toContain(needle);
}, 15000);

it.each(["expired", "corrupt", "rotated", "moved"])("replaces a %s device once and reuses the replacement", async (reason) => {
  const h = makeHarness();
  const device = (rt: TomatoRuntimeDO) => (rt as any).getDevice("maicy", AbortSignal.timeout(8000));
  await device(h.runtime);
  if (reason === "corrupt") h.doDb.exec("UPDATE devices SET device_enc=substr(device_enc,1,2)||CASE substr(device_enc,3,1) WHEN 'A' THEN 'B' ELSE 'A' END||substr(device_enc,4)");
  if (reason === "moved") h.doDb.exec("UPDATE devices SET slot=1");
  if (reason === "expired") vi.useFakeTimers({ toFake: ["Date"] }).setSystemTime(Date.now() + 86400001);
  try {
    const cold = restart(h, reason === "rotated");
    const [a, b] = await Promise.all([device(cold.runtime), device(cold.runtime)]);
    expect(a).toMatchObject({ device_id: b.device_id, cdid: b.cdid, slot: b.slot });
    expect(cold.registrations()).toBe(1);
    const next = restart(h, reason === "rotated");
    expect((await device(next.runtime)).cdid).toBe(a.cdid);
    expect(next.registrations()).toBe(0);
  } finally {
    if (reason === "expired") vi.useRealTimers();
  }
}, 15000);

it("clears a restored device on upstream rejection and registers on the other slot", async () => {
  const h = makeHarness();
  const signal = AbortSignal.timeout(10000);
  await (h.runtime as any).getDevice("maicy", signal);
  const cold = restart(h);
  const rt = cold.runtime as any;
  await executeLaneCall(
    { apiId: "test", lane: "public", host: "example.test", path: "/", sign: "none" },
    { ...rt.lanePorts, transport: { send: async () => trRes(200, '{"code":110001}') } },
    signal, makePublicLane("maicy", "none"),
  );
  expect(h.doDb.prepare("SELECT status, device_enc FROM devices WHERE slot=0").get())
    .toMatchObject({ status: "cooldown", device_enc: null });
  expect((await rt.getDevice("maicy", signal)).slot).toBe(1);
  expect(cold.registrations()).toBe(1);
}, 15000);

it("keeps device keys and chapter text out of DO SQLite", async () => {
  const h = makeHarness();
  // Read chapter body via protocol RPC: decrypted body returned, never stored in DO SQLite.
  const chRes = await h.runtime.invokeMethod({
    trace: { trace_id: "t", call_id: "c" },
    target: "pub",
    method: "readChapter",
    args: ["7422707296066604094", "7777777777777777777"],
  });
  expect(chRes.ok).toBe(true);
  expect(chRes.doTelemetry?.phases).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ stage: "device.lookup", memory_hit: false }),
      expect.objectContaining({
        stage: "device.lock",
        duration_ms: expect.any(Number),
      }),
      expect.objectContaining({
        stage: "device.register",
        duration_ms: expect.any(Number),
      }),
    ]),
  );
  const warm = await h.runtime.invokeMethod({
    target: "pub",
    method: "readChapter",
    args: ["7422707296066604094", "7777777777777777777"],
    trace: { trace_id: "t", call_id: "c" },
  });
  expect(warm.doTelemetry?.phases).toContainEqual(
    expect.objectContaining({ stage: "device.lookup", memory_hit: true }),
  );
  expect(JSON.stringify(warm.doTelemetry)).not.toContain(CHAPTER_MARK);
  const usr = await h.runtime.invokeMethod(
    {
      target: "usr",
      method: "shelfList",
      args: ["shelf", {}],
      trace: { trace_id: "t", call_id: "c" },
    },
    userSessionPorts(h.accounts, 1),
  );
  expect(usr.doTelemetry?.phases).toContainEqual(
    expect.objectContaining({
      stage: "session",
      duration_ms: expect.any(Number),
    }),
  );
  expect(JSON.stringify((chRes as any).value)).toContain(CHAPTER_MARK);

  const dev = await (h.runtime as any).getDevice(
    "j3",
    AbortSignal.timeout(30000),
  );
  expect(dev.keyBytes.byteLength).toBeGreaterThanOrEqual(16);

  const dump = scanDoTables(h.doDb);
  for (const needle of [
    CHAPTER_MARK,
    "秘密章节",
    dev.device_id,
    dev.install_id,
    Buffer.from(dev.keyBytes).toString("base64"),
    Buffer.from(dev.keyBytes).toString("hex"),
  ])
    expect(dump).not.toContain(needle);
}, 30000);

it.each([
  ["public", 3, 350],
  ["user", 2, 450],
] as const)(
  "paces and bounds %s reads and cancels waiters",
  async (lane, max, pace) => {
    const h = makeHarness();
    vi.useFakeTimers();
    try {
      const starts: number[] = [];
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const run = (
        fn: () => Promise<void>,
        exclusive = false,
        signal?: AbortSignal,
      ) => (h.runtime as any).runInLane(lane, pace, fn, exclusive, signal);
      const read = async () => {
        starts.push(Date.now());
        await gate;
      };
      const tasks = Array.from({ length: max + 1 }, () => run(read));
      const controller = new AbortController();
      const cancelled = run(read, false, controller.signal);
      controller.abort();
      await expect(cancelled).rejects.toMatchObject({ code: "INTERRUPTED" });
      await vi.advanceTimersByTimeAsync(pace * (max + 1));
      expect(starts).toHaveLength(max);
      expect(starts[1]! - starts[0]!).toBe(pace);
      release();
      await Promise.all(tasks);
      expect(starts).toHaveLength(max + 1);
    } finally {
      vi.useRealTimers();
    }
  },
);

it("keeps an exclusive write between earlier and later reads", async () => {
  const h = makeHarness();
  const events: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  const run = (name: string, exclusive: boolean) =>
    (h.runtime as any).runInLane(
      "user",
      0,
      async () => {
        events.push(name);
        await gate;
        events.push(name + " done");
      },
      exclusive,
    );
  const tasks = [run("read", false), run("write", true), run("after", false)];
  expect(events).toEqual(["read"]);
  release();
  await Promise.all(tasks);
  expect(events).toEqual([
    "read",
    "read done",
    "write",
    "write done",
    "after",
    "after done",
  ]);
});

it("rejects stale reads, expiry and cookie writes after a rebind or disconnect", async () => {
  const h = makeHarness();
  await seedUserJar(h, { sessionid: "first" });
  const old = userSessionPorts(h.accounts, 1);
  await seedUserJar(h, { sessionid: "second" });
  await old.markUserExpired(1);
  await old.applyUserSetCookies(["stale=1"], 1);
  expect((await old.getUserSession()).status).toBe("unbound");
  expect((await h.accounts.current())?.credentials).toEqual({
    sessionid: "second",
  });
  const current = userSessionPorts(h.accounts, 2);
  await h.accounts.disconnect();
  await current.applyUserSetCookies(["stale=1"], 2);
  expect(await h.accounts.current()).toBeNull();
  expect((await current.getUserSession()).jar).toEqual({});
});

it("drops legacy vault tables and retains cooldowns across cold starts with one registration", async () => {
  const h = makeHarness();
  h.doDb.exec(
    "CREATE TABLE credential(jar_cipher TEXT);INSERT INTO credential VALUES('legacy');CREATE TABLE login_attempts(state_cipher TEXT); ALTER TABLE devices ADD COLUMN payload_cipher TEXT NOT NULL DEFAULT 'legacy';",
  );
  seedDeviceSlot(h, "maicy", 0, {
    cooldownUntil: Date.now() + 60000,
  });
  const rt = new TomatoRuntimeDO(
    h.ctx as any,
    { TOMATO_DB: h.env.TOMATO_DB, LIBRARY: h.env.LIBRARY } as any,
  ) as any;
  const transport = buildFakeTransport();
  rt.transport = transport;
  const send = vi.spyOn(transport, "send");
  const devices = await Promise.all(
    Array.from({ length: 8 }, () =>
      rt.getDevice("maicy", AbortSignal.timeout(6000)),
    ),
  );
  expect(devices.every((d) => d === devices[0] && d.slot === 1)).toBe(true);
  expect(
    send.mock.calls.filter(([req]) => req.url.includes("device_register")),
  ).toHaveLength(1);
  expect(
    h.doDb
      .prepare(
        "SELECT name FROM sqlite_master WHERE name IN ('credential','login_attempts')",
      )
      .all(),
  ).toEqual([]);
  expect(
    h.doDb
      .prepare("PRAGMA table_info(devices)")
      .all()
      .map((row) => row.name),
  ).not.toContain("payload_cipher");
  expect(scanDoTables(h.doDb)).not.toContain("legacy");
});
it("follows history offsets and excludes deleted and non-book entries", async () => {
  const { env } = makeHarness();
  const shelfList = vi.fn(
    async (_view: string, { offset }: { offset: number }) => ({
      json: {
        code: 0,
        data: {
          data_list: offset
            ? [{ book_id: "123458", book_type: 0, book_name: "有效" }]
            : [
                { book_id: "123456", is_delete: 1 },
                { book_id: "123457", book_type: 1 },
              ],
          has_more: !offset,
          next_offset: 2,
        },
      },
      trace: [],
    }),
  );
  const ctx = {
    db: env.TOMATO_DB,
    now: Date.now,
    api: { usr: { shelfList } },
  } as any;
  const result = await handleListShelf(
    { view: "history", force_refresh: true },
    ctx,
  );
  expect(result.items.map((x: any) => x.book_id)).toEqual(["123458"]);
  expect(shelfList.mock.calls.map((x) => x[1].offset)).toEqual([0, 2]);
});

it("guides book progress misses without degrading fresh or cached results", async () => {
  const { env } = makeHarness();
  const progressList = vi.fn(async () => ({ list: [], trace: [] }));
  const ctx = {
    db: env.TOMATO_DB,
    now: Date.now,
    api: { usr: { progressList } },
  } as any;
  for (const force_refresh of [true, false]) {
    const result = await handleGetProgress(
      { view: "book", book_id: "123456", force_refresh },
      ctx,
    );
    expect(result).toMatchObject({
      items: [],
      degraded: false,
      stale: false,
    });
    expect(result.message).toBeTruthy();
  }
});

it("preserves canonical titles on progress refresh and follows mark pages", async () => {
  const { libDb, env } = makeHarness();
  libDb.exec(
    "INSERT INTO tomato_books(book_id,title,created_at,updated_at) VALUES('123456','原名',1,1)",
  );
  const marksRemote = vi.fn(
    async (_view: string, { offset }: { offset: number }) => ({
      json: {
        code: 0,
        data: {
          personal_bookmark_data: [
            { data: { book_id: String(123456 + offset), book_name: "书" } },
          ],
          has_more: offset === 0,
        },
      },
      trace: [],
    }),
  );
  const ctx = {
    db: env.TOMATO_DB,
    now: Date.now,
    api: {
      usr: {
        progressList: async () => ({
          list: [{ book_id: "123456", book_name: "别名", item_id: "123457" }],
          trace: [],
        }),
        marksRemote,
      },
    },
  } as any;
  await handleGetProgress({ force_refresh: true }, ctx);
  expect(
    libDb
      .prepare("SELECT title FROM tomato_books WHERE book_id='123456'")
      .get(),
  ).toMatchObject({ title: "原名" });
  await handleListMarks(
    { view: "books", origin: "remote", force_refresh: true },
    ctx,
  );
  expect(marksRemote.mock.calls.map((x) => x[1].offset)).toEqual([0, 1]);
});

it("starts lanes FIFO with start-to-start pacing and enforces queue cap", async () => {
  const h = makeHarness();
  const order: number[] = [];
  const times: number[] = [];
  const tasks = Array.from({ length: 4 }, (_, i) =>
    (h.runtime as any).runInLane("public", 25, async () => {
      order.push(i);
      times.push(Date.now());
      await new Promise((r) => setTimeout(r, 5));
      return i;
    }),
  );
  await Promise.all(tasks);
  expect(order).toEqual([0, 1, 2, 3]);
  for (let i = 1; i < times.length; i++)
    expect(times[i]! - times[i - 1]!).toBeGreaterThanOrEqual(20);

  // Queue cap 16 -> BUSY for 17th.
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const held = Array.from({ length: 16 }, () =>
    (h.runtime as any)
      .runInLane("user", 0, () => gate)
      .catch((e: unknown) => e),
  );
  await new Promise((r) => setTimeout(r, 10));
  await expect(
    (h.runtime as any).runInLane("user", 0, async () => 1),
  ).rejects.toMatchObject({ code: "BUSY" });
  release();
  await Promise.all(held);
});

it("reconcileFromCron re-arms lost alarms for active jobs", async () => {
  const h = makeHarness();
  const now = Date.now();
  await h.env.TOMATO_DB.batch([
    (h.env.TOMATO_DB as any)
      .prepare(
        "INSERT INTO tomato_books (book_id, title, created_at, updated_at) VALUES ('7422707296066604094', '书', ?, ?)",
      )
      .bind(now, now),
    (h.env.TOMATO_DB as any)
      .prepare(
        "INSERT INTO tomato_archive_jobs (book_id, status, next_run_at, created_at, updated_at) VALUES ('7422707296066604094', 'queued', ?, ?, ?)",
      )
      .bind(now - 1000, now, now),
  ]);
  h.setAlarm(null);
  const r = await h.runtime.reconcileFromCron();
  expect(r.rearmed_jobs).toBeGreaterThanOrEqual(1);
  expect(h.getAlarm()).not.toBeNull();
  expect((await h.runtime.getRuntimeSummary()).next_alarm_at).not.toBeNull();
});

it("keeps DO SQLite strictly runtime-only and chains Alarm slices", async () => {
  const h = makeHarness();
  const now = Date.now();
  const bookId = "7422707296066608888";
  const items = Array.from({ length: 200 }, (_, i) => ({
    item_id: String(9600000000000000000n + BigInt(i)),
    title: `第${i + 1}章`,
    version: "v1",
  }));

  // Add upstream directory & batch_full to fake transport.
  const baseT = (h.runtime as any).transport;
  (h.runtime as any).transport = {
    async send(req: any) {
      const u = new URL(req.url);
      if (u.pathname.includes("/directory/all_items/v")) {
        return trRes(
          200,
          JSON.stringify({ code: 0, data: { item_data_list: items } }),
        );
      }
      if (u.pathname.includes("/reader/batch_full/v")) {
        const ids = (u.searchParams.get("item_ids") || "")
          .split(",")
          .filter(Boolean);
        const data: Record<string, any> = {};
        for (const id of ids)
          data[id] = {
            code: 0,
            crypt_status: 1,
            content: `<p idx="0">闹钟切片正文第${id.slice(-2)}章宁姚在剑气长城上修炼剑术对抗妖族大军的波澜壮阔故事段落，此处特意加长文字以确保整体字符串长度稳稳超过五十个字符满足落盘验收门槛。</p>`,
          };
        return trRes(200, JSON.stringify({ code: 0, data }));
      }
      return baseT.send(req);
    },
  };

  await h.env.TOMATO_DB.batch([
    (h.env.TOMATO_DB as any)
      .prepare(
        "INSERT INTO tomato_books (book_id, title, created_at, updated_at) VALUES (?, '闹钟书', ?, ?)",
      )
      .bind(bookId, now, now),
    (h.env.TOMATO_DB as any)
      .prepare(
        "INSERT INTO tomato_archive_jobs (book_id, status, start_order, cursor_order, batch_size, batches_per_slice, pacing_ms, next_run_at, created_at, updated_at) VALUES (?, 'queued', 0, 0, 30, 4, 1250, 0, ?, ?)",
      )
      .bind(bookId, now, now),
  ]);

  const tables = h.doDb
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all()
    .map((r: any) => r.name);
  expect(tables.length).toBeGreaterThan(0);
  expect(tables).not.toContain("credential");
  expect(tables).not.toContain("login_attempts");

  await h.runtime.alarm();
  const j1 = await h.env.TOMATO_DB.prepare(
    "SELECT status, cursor_order, completed_chapters FROM tomato_archive_jobs WHERE book_id = ?",
  )
    .bind(bookId)
    .first<any>();
  expect(j1.status).not.toBe("completed");
  expect(j1.cursor_order).toBe(120); // 4 batches * 30 chapters per slice
  expect(h.getAlarm()).not.toBeNull(); // self-chained next Alarm scheduled
  expect((await h.runtime.getRuntimeSummary()).next_alarm_at).toBe(
    h.getAlarm(),
  );

  // Run next chained Alarm to advance further without manual seeding.
  await h.runtime.alarm();
  const j2 = await h.env.TOMATO_DB.prepare(
    "SELECT completed_chapters FROM tomato_archive_jobs WHERE book_id = ?",
  )
    .bind(bookId)
    .first<any>();
  expect(j2.completed_chapters).toBeGreaterThan(j1.completed_chapters);
}, 60_000);

it("reconcileFromCron re-arms due cooldown jobs and future MIN(next_run_at) when alarm is missing", async () => {
  const now = Date.now();
  {
    const h = makeHarness();
    const dueAt = Date.now() - 2000;
    await h.env.TOMATO_DB.batch([
      (h.env.TOMATO_DB as any)
        .prepare(
          "INSERT INTO tomato_books (book_id, title, created_at, updated_at) VALUES ('7422707296066699001', '冷却书', ?, ?)",
        )
        .bind(now, now),
      (h.env.TOMATO_DB as any)
        .prepare(
          "INSERT INTO tomato_archive_jobs (book_id, status, next_run_at, created_at, updated_at) VALUES ('7422707296066699001', 'cooldown', ?, ?, ?)",
        )
        .bind(dueAt, now, now),
    ]);
    h.setAlarm(null);
    const r = await h.runtime.reconcileFromCron();
    expect(r.rearmed_jobs).toBeGreaterThanOrEqual(1);
    expect(h.getAlarm()).not.toBeNull();
  }
  {
    const h = makeHarness();
    const futureAt = Date.now() + 180_000;
    await h.env.TOMATO_DB.batch([
      (h.env.TOMATO_DB as any)
        .prepare(
          "INSERT INTO tomato_books (book_id, title, created_at, updated_at) VALUES ('7422707296066699002', '未来冷却书', ?, ?)",
        )
        .bind(now, now),
      (h.env.TOMATO_DB as any)
        .prepare(
          "INSERT INTO tomato_archive_jobs (book_id, status, next_run_at, created_at, updated_at) VALUES ('7422707296066699002', 'cooldown', ?, ?, ?)",
        )
        .bind(futureAt, now, now),
    ]);
    h.setAlarm(null);
    const r = await h.runtime.reconcileFromCron();
    expect(r.rearmed_jobs).toBeGreaterThanOrEqual(1);
    expect(h.getAlarm()).toBe(futureAt);
  }
});

function seedDeviceSlot(
  h: ReturnType<typeof makeHarness>,
  kind: "maicy" | "j3",
  slot: number,
  opts: {
    cooldownUntil?: number;
  } = {},
) {
  const now = Date.now();
  h.doDb
    .prepare(
      "INSERT INTO devices(profile_kind,slot,status,cooldown_until,created_at,updated_at) VALUES(?,?,?,?,?,?)",
    )
    .run(kind, slot, "cooldown", opts.cooldownUntil ?? now + 60_000, now, now);
}

it("cools only slot 0 for 5min and lazily registers slot 1 without overwriting slot 0", async () => {
  const h = makeHarness();
  const rt = h.runtime as any;
  const baseT = rt.transport as HttpTransport;
  let regCalls = 0;
  let seq = 0;
  rt.transport = {
    async send(req: TransportRequest) {
      if (req.url.includes("device_register")) {
        regCalls++;
        seq++;
        const id = seq === 1 ? "7000000000000000001" : "7999999999999999999";
        return trRes(
          200,
          JSON.stringify({
            device_id_str: id,
            install_id_str: "8999999999999999999",
          }),
        );
      }
      return baseT.send(req);
    },
  } as HttpTransport;

  const first = await rt.getDevice("maicy", AbortSignal.timeout(10000));
  expect(first.slot).toBe(0);
  regCalls = 0;

  const beforeRotate = Date.now();
  await rt.rotateDevice("maicy", 0);
  const row0 = h.doDb
    .prepare("SELECT * FROM devices WHERE profile_kind='maicy' AND slot=0")
    .get() as any;
  expect(row0.status).toBe("cooldown");
  expect(row0.cooldown_until).toBeGreaterThanOrEqual(beforeRotate + 300_000);
  expect(row0.cooldown_until).toBeLessThan(Date.now() + 301_000);
  expect(row0).not.toHaveProperty("payload_cipher");

  const second = await rt.getDevice("maicy", AbortSignal.timeout(10000));
  expect(second.slot).toBe(1);
  expect(second.device_id).toBe("7999999999999999999");
  expect(regCalls).toBe(1);
  const row0After = h.doDb
    .prepare("SELECT * FROM devices WHERE profile_kind='maicy' AND slot=0")
    .get() as any;
  expect(row0After.status).toBe("cooldown");
  expect(row0After.cooldown_until).toBe(row0.cooldown_until);
  expect(row0After).not.toHaveProperty("payload_cipher");
}, 15_000);

it("switches to an already active slot 1 with zero device_register calls", async () => {
  const h = makeHarness();
  const rt = h.runtime as any;
  const baseT = rt.transport as HttpTransport;
  let regCalls = 0;
  let seq = 0;
  rt.transport = {
    async send(req: TransportRequest) {
      if (req.url.includes("device_register")) {
        regCalls++;
        seq++;
        const id = seq === 2 ? "7000000000000000012" : "7000000000000000011";
        return trRes(
          200,
          JSON.stringify({
            device_id_str: id,
            install_id_str: "8000000000000000011",
          }),
        );
      }
      return baseT.send(req);
    },
  } as HttpTransport;
  // TomatoRuntimeDO.getDevice() returns the first live slot under deviceMutex, so seed both active slots via registerSlot without touching deviceMem/attachDeviceSlot.
  await rt.registerSlot("maicy", 0, AbortSignal.timeout(10000));
  await rt.registerSlot("maicy", 1, AbortSignal.timeout(10000));
  const slot0 = await rt.getDevice("maicy", AbortSignal.timeout(5000));
  expect(slot0.slot).toBe(0);
  const rowsBefore = h.doDb
    .prepare(
      "SELECT slot, status, cooldown_until FROM devices WHERE profile_kind='maicy' ORDER BY slot",
    )
    .all() as any[];
  expect(rowsBefore.map((r) => [r.slot, r.status, r.cooldown_until])).toEqual([
    [0, "active", 0],
    [1, "active", 0],
  ]);
  expect((await rt.getRuntimeSummary()).maicy_ready).toBe(2);

  regCalls = 0;
  await rt.rotateDevice("maicy", 0);
  const dev = await rt.getDevice("maicy", AbortSignal.timeout(5000));
  expect(dev.slot).toBe(1);
  expect(dev.device_id).toBe("7000000000000000012");
  expect(regCalls).toBe(0);
  const row0After = h.doDb
    .prepare(
      "SELECT status, cooldown_until FROM devices WHERE profile_kind='maicy' AND slot=0",
    )
    .get() as any;
  expect(row0After.status).toBe("cooldown");
  expect(row0After.cooldown_until).toBeGreaterThan(Date.now());
  expect((await rt.getRuntimeSummary()).maicy_ready).toBe(1);
}, 15_000);

it("throws RATE_LIMITED with retryAfterSec when both slots cool without registering", async () => {
  const h = makeHarness();
  const now = Date.now();
  seedDeviceSlot(h, "j3", 0, {
    cooldownUntil: now + 120_000,
  });
  seedDeviceSlot(h, "j3", 1, {
    cooldownUntil: now + 240_000,
  });
  const rt = h.runtime as any;
  const baseT = rt.transport as HttpTransport;
  let regCalls = 0;
  rt.transport = {
    async send(req: TransportRequest) {
      if (req.url.includes("device_register")) regCalls++;
      return baseT.send(req);
    },
  } as HttpTransport;
  try {
    await rt.getDevice("j3", AbortSignal.timeout(5000));
    expect.unreachable("expected RATE_LIMITED");
  } catch (e: any) {
    expect(e.code).toBe("RATE_LIMITED");
    expect(e.opts.retryAfterSec).toBeGreaterThan(110);
    expect(e.opts.retryAfterSec).toBeLessThanOrEqual(120);
  }
  expect(regCalls).toBe(0);
});

it("recovers an expired cooldown slot and refreshes API-153 key in place", async () => {
  const h = makeHarness();
  seedDeviceSlot(h, "maicy", 0, {
    cooldownUntil: Date.now() - 1000,
  });
  const rt = h.runtime as any;
  const dev = await rt.getDevice("maicy", AbortSignal.timeout(5000));
  expect(dev.slot).toBe(0);
  expect(
    (
      h.doDb
        .prepare(
          "SELECT status FROM devices WHERE profile_kind='maicy' AND slot=0",
        )
        .get() as any
    ).status,
  ).toBe("active");
  const key = await dev.refreshKey();
  expect(key.keyver).toBe(1);
  expect(Buffer.from(key.keyBytes).toString()).toBe("0123456789abcdef");
  const again = await rt.getDevice("maicy", AbortSignal.timeout(5000));
  expect(again.slot).toBe(0);
  expect(String(again.keyver)).toBe("1");
});

it.each([
  ["maicy", 403, {}],
  ["maicy", 200, { code: 110001 }],
  ["j3", 200, { code: "110001" }],
] as const)("evicts a restored %s slot on key rejection %i %j", async (kind, status, body) => {
  const h = makeHarness();
  const signal = AbortSignal.timeout(10000);
  await (h.runtime as any).getDevice(kind, signal);
  const cold = restart(h);
  const rt = cold.runtime as any;
  const dev = await rt.getDevice(kind, signal);
  expect(cold.registrations()).toBe(0);
  rt.transport.send.mockResolvedValueOnce(trRes(status, JSON.stringify(body)));
  await expect(dev.refreshKey()).rejects.toMatchObject({ opts: { httpStatus: status } });
  expect(h.doDb.prepare("SELECT status, device_enc FROM devices WHERE slot=0").get())
    .toMatchObject({ status: "cooldown", device_enc: null });
  const replacement = await rt.getDevice(kind, signal);
  expect(replacement.slot).toBe(1);
  expect(cold.registrations()).toBe(1);
  const next = restart(h);
  expect(await (next.runtime as any).getDevice(kind, signal))
    .toMatchObject({ slot: 1, cdid: replacement.cdid });
  expect(next.registrations()).toBe(0);
}, 15000);

it.each(["maicy", "j3"])("keeps %s after temporary renewal errors and restores its new key version", async (kind) => {
  const h = makeHarness();
  const signal = AbortSignal.timeout(10000);
  const rt = restart(h).runtime as any;
  const dev = await rt.getDevice(kind, signal);
  rt.transport.send.mockResolvedValueOnce(trRes(200, '{"code":0,"data":{}}'))
    .mockRejectedValueOnce(new Error("network"));
  for (let i = 0; i < 2; i++) {
    await expect(dev.refreshKey()).rejects.toThrow();
    expect((await rt.getDevice(kind, signal)).cdid).toBe(dev.cdid);
    expect(h.doDb.prepare("SELECT status, device_enc FROM devices WHERE slot=0").get())
      .toMatchObject({ status: "active", device_enc: expect.any(String) });
  }
  rt.transport.send.mockResolvedValueOnce(trRes(200, JSON.stringify({
    code: 0, data: { key: KEY_B64, keyver: 2 },
  })));
  await dev.refreshKey();
  const next = restart(h);
  expect(await (next.runtime as any).getDevice(kind, signal))
    .toMatchObject({ cdid: dev.cdid, slot: 0, keyver: 2 });
  expect(next.registrations()).toBe(0);
}, 15000);

it("marks a failed open slot cooldown for 10min and stops when all slots cool", async () => {
  const h = makeHarness();
  const now = Date.now();
  seedDeviceSlot(h, "maicy", 0, {
    cooldownUntil: now + 60_000,
  });
  const rt = h.runtime as any;
  let regCalls = 0;
  rt.transport = {
    async send(req: TransportRequest) {
      if (req.url.includes("device_register")) {
        regCalls++;
        return trRes(500, '{"error":"fail"}');
      }
      return trRes(200, '{"code":0}');
    },
  } as HttpTransport;
  await expect(
    rt.getDevice("maicy", AbortSignal.timeout(5000)),
  ).rejects.toMatchObject({ code: "RATE_LIMITED" });
  expect(regCalls).toBe(1);
  const row1 = h.doDb
    .prepare("SELECT * FROM devices WHERE profile_kind='maicy' AND slot=1")
    .get() as any;
  expect(row1.status).toBe("cooldown");
  expect(row1.cooldown_until - Date.now()).toBeGreaterThan(590_000);
  expect(row1.cooldown_until - Date.now()).toBeLessThanOrEqual(600_000);
});

async function seedUserJar(
  h: ReturnType<typeof makeHarness>,
  jar: Record<string, string>,
) {
  expect(
    await h.accounts.connectCookie(async () => ({
      account_id: "42",
      display_name: null,
      credentials: jar,
    })),
  ).toBe(true);
}

function laneTestPorts(
  h: ReturnType<typeof makeHarness>,
  transport: HttpTransport,
): LaneRuntimePorts {
  const base = (h.runtime as any).lanePorts as LaneRuntimePorts;
  return {
    ...base,
    ...userSessionPorts(h.accounts, 1),
    transport,
    getDevice: async () =>
      ({
        device_id: "7123456789012345678",
        install_id: "8123456789012345678",
        slot: 0,
      }) as any,
  };
}

async function waitFor(check: () => boolean): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  expect(check()).toBe(true);
}

it("P1-1: marks 401/103006 expired inside the lane before a queued exclusive POST can send", async () => {
  for (const tc of [
    { status: 401, body: '{"code":-1}' },
    { status: 200, body: '{"code":103006}' },
  ]) {
    const h = makeHarness();
    await seedUserJar(h, { sessionid: "initial-session-token-123456" });
    const methods: string[] = [];
    let releaseGet!: () => void;
    const getGate = new Promise<void>((r) => {
      releaseGet = r;
    });
    const transport: HttpTransport = {
      async send(req) {
        methods.push(req.method);
        if (req.method === "GET") {
          await getGate;
          return trRes(tc.status, tc.body);
        }
        return trRes(200, '{"code":0}');
      },
    };
    const ports = laneTestPorts(h, transport);
    const signal = AbortSignal.timeout(10_000);
    const getP = executeUserLaneCall(
      {
        apiId: "API-123",
        lane: "user",
        host: "https://api5-normal-sinfonlineb.fqnovel.com",
        path: "/reading/bookapi/bookshelf/list/v1/",
        sign: "none",
        pacingMs: 0,
      },
      ports,
      signal,
    );
    await waitFor(() => methods.length === 1);
    const queuedPost = executeUserLaneCall(
      {
        apiId: "API-134",
        lane: "user",
        host: "https://fanqienovel.com",
        path: "/reading/bookapi/bookshelf/add/v:version/",
        method: "POST",
        sign: "none",
        exclusive: true,
        pacingMs: 0,
      },
      ports,
      signal,
    );
    const settled = Promise.allSettled([getP, queuedPost]);
    releaseGet();
    const [g, w] = await settled;
    expect(g.status).toBe("rejected");
    expect((g as PromiseRejectedResult).reason.code).toBe("TOOL_NOT_ALLOWED");
    expect(w.status).toBe("rejected");
    expect((w as PromiseRejectedResult).reason.code).toBe("TOOL_NOT_ALLOWED");
    expect(methods).toEqual(["GET"]);
    expect((await h.accounts.status()).session_status).toBe("expired");
    expect(await h.accounts.current()).toBeNull();
  }
});

it("P1-2: merges concurrent Set-Cookie deltas in main D1 and drops stale epoch cookies", async () => {
  const h = makeHarness();
  await seedUserJar(h, {
    sessionid: "initial-session-token-123456",
    target: "to-delete",
  });
  const pending = new Map<string, (r: TransportResponse) => void>();
  const cookieRes = (lines: string[]) => {
    const headers = new Headers();
    for (const l of lines) headers.append("Set-Cookie", l);
    return {
      status: 200,
      headers,
      setCookies: lines,
      body: new TextEncoder().encode('{"code":0}'),
      json: () => ({ code: 0 }),
      text: () => '{"code":0}',
    } satisfies TransportResponse;
  };
  const transport: HttpTransport = {
    send(req) {
      const q = new URL(req.url).searchParams.get("q")!;
      return new Promise<TransportResponse>((resolve) => {
        pending.set(q, resolve);
      });
    },
  };
  const ports = laneTestPorts(h, transport);
  const signal = AbortSignal.timeout(10_000);
  const callGet = (q: string) =>
    executeUserLaneCall(
      {
        apiId: "API-123",
        lane: "user",
        host: "https://api5-normal-sinfonlineb.fqnovel.com",
        path: "/reading/bookapi/bookshelf/list/v1/",
        sign: "none",
        bag: "raw",
        query: { q },
        pacingMs: 0,
      },
      ports,
      signal,
    );

  const r1 = callGet("1");
  const r2 = callGet("2");
  await waitFor(() => pending.size === 2);
  pending.get("2")!(cookieRes(["b=2", "target=; Max-Age=0"]));
  await r2;
  pending.get("1")!(cookieRes(["a=1"]));
  await r1;

  const merged = (await ports.getUserSession!())!;
  expect(merged.jar.a).toBe("1");
  expect(merged.jar.b).toBe("2");
  expect("target" in merged.jar).toBe(false);
  expect(merged.jar.sessionid).toBe("initial-session-token-123456");

  const stale = callGet("3");
  await waitFor(() => pending.has("3"));
  await seedUserJar(h, { sessionid: "new-epoch-session-token-789" });
  pending.get("3")!(
    cookieRes(["stale=1", "sessionid=old-session", "fresh=corrupt"]),
  );
  await stale;

  const afterSwitch = await userSessionPorts(h.accounts, 2).getUserSession();
  expect(afterSwitch.epoch).toBe(2);
  expect(afterSwitch.jar.sessionid).toBe("new-epoch-session-token-789");
  expect("stale" in afterSwitch.jar).toBe(false);
  expect("fresh" in afterSwitch.jar).toBe(false);
});

it("P1-4: caller cancellation never writes device cooldown and a later normal request registers", async () => {
  const h = makeHarness();
  const rt = h.runtime as any;
  const baseT = rt.transport as HttpTransport;
  let regCalls = 0;
  rt.transport = {
    async send(req: TransportRequest) {
      if (req.url.includes("device_register")) regCalls++;
      return baseT.send(req);
    },
  } as HttpTransport;

  const ac = new AbortController();
  ac.abort();
  await expect(rt.getDevice("j3", ac.signal)).rejects.toMatchObject({
    code: "INTERRUPTED",
  });

  let releaseLock: (() => void) | undefined;
  const heldLock = rt.withDeviceLock(
    () => new Promise<void>((r) => (releaseLock = r)),
  );
  await waitFor(() => typeof releaseLock === "function");
  const ac2 = new AbortController();
  const outcome = rt.getDevice("j3", ac2.signal).catch((e: unknown) => e);
  ac2.abort();
  releaseLock!();
  await heldLock;
  expect(await outcome).toMatchObject({ code: "INTERRUPTED" });

  const rows = h.doDb
    .prepare(
      "SELECT status, cooldown_until FROM devices WHERE profile_kind = 'j3'",
    )
    .all();
  expect(rows).toEqual([]);
  expect(regCalls).toBe(0);

  const dev = await rt.getDevice("j3", AbortSignal.timeout(10_000));
  expect(dev.slot).toBe(0);
  expect(dev.keyBytes.byteLength).toBeGreaterThanOrEqual(16);
  expect(regCalls).toBe(1);
  const activeRows = h.doDb
    .prepare(
      "SELECT status FROM devices WHERE profile_kind = 'j3' AND status = 'active'",
    )
    .all();
  expect(activeRows).toHaveLength(1);
}, 15_000);

it("chunks upsertBooks IN lookups under D1's 100-parameter limit for large history refreshes", async () => {
  const { env } = makeHarness();
  const baseDb = env.TOMATO_DB;
  const limitedDb = withBindLimit(baseDb);
  const total = 485;
  const allRows = Array.from({ length: total }, (_, i) => ({
    book_id: String(7000000000000000000n + BigInt(i)),
    book_type: 0,
    book_name: `历史书${i}`,
    author_name: `作者${i}`,
    read_timestamp_ms: 1700000000000 + i,
  }));
  const shelfList = vi.fn(
    async (_view: string, { offset }: { offset: number }) => {
      const chunk = allRows.slice(offset, offset + 100);
      if (offset === 0) chunk.push(allRows[0]!);
      return {
        json: {
          code: 0,
          data: {
            data_list: chunk,
            has_more: offset + 100 < total ? 1 : 0,
            next_offset: offset + 100,
          },
        },
        trace: [`API-133:0`],
      };
    },
  );
  const ctx = {
    db: limitedDb,
    now: Date.now,
    api: { usr: { shelfList } },
  } as any;

  const first = await handleListShelf(
    { view: "history", force_refresh: true, limit: 30 },
    ctx,
  );
  expect(first).toMatchObject({
    view: "history",
    total: total + 1,
    returned: 30,
    source: "upstream",
    stale: false,
    degraded: false,
  });

  const second = await handleListShelf(
    { view: "history", force_refresh: true, limit: 30 },
    ctx,
  );
  expect(second).toMatchObject({
    source: "upstream",
    stale: false,
    degraded: false,
  });
});

it("readWithSnapshot records sanitized LOCAL_ERROR trace for non-TomatoError failures", async () => {
  const { env } = makeHarness();
  const baseNow = 1_700_000_000_000;
  await readWithSnapshot({
    db: env.TOMATO_DB,
    lane: "user",
    accountScope: "acct",
    apiId: "API-133",
    tier: "F5",
    windowSec: 120,
    params: { view: "history" },
    now: baseNow,
    fetcher: async () => ({
      value: { rows: [{ book_id: "1" }] },
      meaningful: true,
      trace: ["API-133:0"],
    }),
  });
  const degraded = await readWithSnapshot({
    db: env.TOMATO_DB,
    lane: "user",
    accountScope: "acct",
    apiId: "API-133",
    tier: "F5",
    windowSec: 120,
    params: { view: "history" },
    forceRefresh: true,
    now: baseNow + 1000,
    fetcher: async () => {
      throw new Error("D1_ERROR: secret sql detail");
    },
  });
  expect(degraded.value).toEqual({ rows: [{ book_id: "1" }] });
  expect(degraded.meta.stale).toBe(true);
  expect(degraded.meta.degraded).toBe(true);
  expect(degraded.meta.refreshErrorCode).toBe("REQUEST_FAILED");
  expect(degraded.meta.message).toBeTruthy();
  expect(degraded.meta.trace).toEqual(["API-133:LOCAL_ERROR"]);
  expect(JSON.stringify(degraded)).not.toContain("secret sql detail");
});

it("coalesces concurrent readWithSnapshot refreshes with cancel isolation and samples fetched_at on completion", async () => {
  const { libDb, env } = makeHarness();
  let clock = 1_700_000_000_000;
  const nowFn = () => clock;
  let calls = 0;
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));

  const ac1 = new AbortController();
  const ac2 = new AbortController();
  const common = {
    db: env.TOMATO_DB,
    lane: "user" as const,
    accountScope: "sf-acct",
    apiId: "API-133",
    tier: "F5" as const,
    windowSec: 120,
    params: { view: "history" },
    forceRefresh: true,
    nowFn,
    fetcher: async () => {
      calls++;
      await gate;
      clock += 3500;
      return {
        value: { ok: true, n: calls },
        meaningful: true,
        trace: ["API-133:0"],
      };
    },
  };

  const p1 = readWithSnapshot({ ...common, now: clock, signal: ac1.signal });
  const p2 = readWithSnapshot({ ...common, now: clock, signal: ac2.signal });
  await waitFor(() => calls === 1);
  ac1.abort();
  await expect(p1).rejects.toMatchObject({ code: "INTERRUPTED" });

  release();
  const r2 = await p2;
  expect(calls).toBe(1);
  expect(r2.value).toEqual({ ok: true, n: 1 });
  expect(r2.meta.freshness.fetched_at).toBe(
    new Date(1_700_000_003_500).toISOString(),
  );
  expect(r2.meta.freshness.age_sec).toBe(0);
  const snapRow = libDb
    .prepare(
      "SELECT fetched_at FROM tomato_snapshots WHERE account_scope = 'sf-acct'",
    )
    .get() as { fetched_at: number };
  expect(snapRow.fetched_at).toBe(1_700_000_003_500);

  // Entry was cleaned up on settlement so a subsequent force refresh runs again.
  const r3 = await readWithSnapshot({
    ...common,
    now: clock,
    fetcher: async () => {
      calls++;
      clock += 1000;
      return { value: { ok: true, n: calls }, meaningful: true, trace: [] };
    },
  });
  expect(calls).toBe(2);
  expect(r3.value).toEqual({ ok: true, n: 2 });

  // All waiters cancelling aborts the flight and cleans up so a later call restarts.
  let gate2Release!: () => void;
  const gate2 = new Promise<void>((r) => (gate2Release = r));
  const ac3 = new AbortController();
  const p3 = readWithSnapshot({
    ...common,
    now: clock,
    signal: ac3.signal,
    fetcher: async () => {
      calls++;
      await gate2;
      return { value: { ok: true, n: calls }, meaningful: true, trace: [] };
    },
  });
  await waitFor(() => calls === 3);
  ac3.abort();
  await expect(p3).rejects.toMatchObject({ code: "INTERRUPTED" });
  gate2Release();
  const r4 = await readWithSnapshot({
    ...common,
    now: clock,
    fetcher: async () => {
      calls++;
      return { value: { ok: true, n: calls }, meaningful: true, trace: [] };
    },
  });
  expect(calls).toBe(4);
  expect(r4.value).toEqual({ ok: true, n: 4 });
});

it("coalesces concurrent shelf refreshes, drops fake last_read_at, syncs status and guards enrich negative cache", async () => {
  const { libDb, env } = makeHarness();
  const readMs = 1_700_000_123_456;
  const modifyMs = 1_700_009_999_999;
  const readBid = "7100000000000000001";
  const unreadBid = "7100000000000000002";
  libDb.exec(
    `INSERT INTO tomato_books(book_id, title, created_at, updated_at) VALUES ('${readBid}', '原名保留', 1, 1)`,
  );
  libDb.exec(
    `INSERT INTO tomato_progress(book_id, item_id, chapter_title, paragraph_id, paragraph_offset, progress_rate, read_timestamp_ms, source, synced_at)
     VALUES ('${readBid}', '111', '第一章', '0', 0, 10, ${readMs}, 'upstream', 1)`,
  );

  let shelfCalls = 0;
  let enrichCalls = 0;
  let releaseShelf!: () => void;
  const shelfGate = new Promise<void>((r) => (releaseShelf = r));
  let enrichShouldFail = true;

  const makeCtx = (signal?: AbortSignal) =>
    ({
      db: env.TOMATO_DB,
      now: () => 1_700_000_500_000,
      signal,
      api: {
        usr: {
          shelfList: vi.fn(async (kind: string) => {
            if (kind === "shelf") {
              shelfCalls++;
              await shelfGate;
              return {
                json: {
                  code: 0,
                  data: {
                    book_shelf_info_all: [
                      {
                        book_id: readBid,
                        group_id: "",
                        group_name: "",
                        modify_time: modifyMs,
                        serial_count: 120,
                        creation_status: 0,
                      },
                      {
                        book_id: unreadBid,
                        group_id: "",
                        group_name: "",
                        modify_time: modifyMs,
                        serial_count: 45,
                        creation_status: "1",
                      },
                    ],
                  },
                },
                trace: ["API-123:0"],
              };
            }
            enrichCalls++;
            if (enrichShouldFail)
              return { json: { code: 101003, data: null }, trace: [] };
            return {
              json: {
                code: 0,
                data: {
                  detail_list: [
                    {
                      book_id: readBid,
                      book_name: "不应覆盖原名",
                      author_name: "作者甲",
                    },
                    {
                      book_id: unreadBid,
                      book_name: "新书名",
                      author: "作者乙",
                    },
                  ],
                },
              },
              trace: ["API-130:0"],
            };
          }),
        },
      },
    }) as any;

  const ac = new AbortController();
  const s1 = handleListShelf(
    { view: "shelf", force_refresh: true },
    makeCtx(ac.signal),
  );
  const s2 = handleListShelf({ view: "shelf", force_refresh: true }, makeCtx());
  await waitFor(() => shelfCalls === 1);
  ac.abort();
  await expect(s1).rejects.toMatchObject({ code: "INTERRUPTED" });
  releaseShelf();
  const res = await s2;
  expect(shelfCalls).toBe(1);
  expect(enrichCalls).toBe(1);

  const byId = new Map<string, any>(res.items.map((x: any) => [x.book_id, x]));
  expect(byId.get(readBid)).toMatchObject({
    title: "原名保留",
    serial_count: 120,
    creation_status: "completed",
    last_read_at: new Date(readMs).toISOString(),
  });
  expect(byId.get(unreadBid)).toMatchObject({
    serial_count: 45,
    creation_status: "ongoing",
  });
  expect("last_read_at" in byId.get(unreadBid)).toBe(false);

  // Failed API-130 payload must not have written 24h negative-cache rows.
  const negRows = libDb
    .prepare(
      "SELECT COUNT(*) AS n FROM tomato_snapshots WHERE api_id = 'API-130'",
    )
    .get() as { n: number };
  expect(negRows.n).toBe(0);

  // Second refresh recovers authors and preserves canonical title.
  enrichShouldFail = false;
  const res2 = await handleListShelf(
    { view: "shelf", force_refresh: true },
    makeCtx(),
  );
  const byId2 = new Map<string, any>(
    res2.items.map((x: any) => [x.book_id, x]),
  );
  expect(byId2.get(readBid)).toMatchObject({
    title: "原名保留",
    author: "作者甲",
  });
  expect(byId2.get(unreadBid)).toMatchObject({
    title: "新书名",
    author: "作者乙",
  });
  const negRowsAfter = libDb
    .prepare(
      "SELECT COUNT(*) AS n FROM tomato_snapshots WHERE api_id = 'API-130'",
    )
    .get() as { n: number };
  expect(negRowsAfter.n).toBe(2);
});

it("P1-1: cancelled shelf and snapshot refreshes never overwrite newer data", async () => {
  // 1) Shelf refresh: A hangs on [1], A cancels, B writes [2], then A resolves [1].
  const { libDb, env } = makeHarness();
  let releaseA!: () => void;
  const gateA = new Promise<void>((r) => (releaseA = r));
  let calls = 0;
  const makeCtx = (signal?: AbortSignal) =>
    ({
      db: env.TOMATO_DB,
      now: () => 1_700_001_000_000,
      signal,
      api: {
        usr: {
          shelfList: vi.fn(async (kind: string) => {
            if (kind === "shelf") {
              calls++;
              const n = calls;
              if (n === 1) {
                await gateA;
                return {
                  json: {
                    code: 0,
                    data: {
                      book_shelf_info_all: [
                        { book_id: "7200000000000000001", modify_time: 100 },
                      ],
                    },
                  },
                  trace: ["API-123:0"],
                };
              }
              return {
                json: {
                  code: 0,
                  data: {
                    book_shelf_info_all: [
                      { book_id: "7200000000000000002", modify_time: 200 },
                    ],
                  },
                },
                trace: ["API-123:0"],
              };
            }
            return { json: { code: 0, data: { detail_list: [] } }, trace: [] };
          }),
        },
      },
    }) as any;

  const acA = new AbortController();
  const shelfA = handleListShelf(
    { view: "shelf", force_refresh: true, enrich: false },
    makeCtx(acA.signal),
  );
  await waitFor(() => calls === 1);
  acA.abort();
  await expect(shelfA).rejects.toMatchObject({ code: "INTERRUPTED" });

  const shelfB = await handleListShelf(
    { view: "shelf", force_refresh: true, enrich: false },
    makeCtx(),
  );
  expect(shelfB.items.map((x: any) => x.book_id)).toEqual([
    "7200000000000000002",
  ]);
  releaseA();
  await new Promise((r) => setTimeout(r, 30));
  const shelfRows = libDb
    .prepare("SELECT book_id FROM tomato_shelf WHERE in_shelf = 1")
    .all() as { book_id: string }[];
  expect(shelfRows.map((x) => x.book_id)).toEqual(["7200000000000000002"]);

  // 2) Snapshot refresh: A hangs on [1], A cancels, B writes [2], then A resolves [1].
  let releaseSnapA!: () => void;
  const snapGateA = new Promise<void>((r) => (releaseSnapA = r));
  const acSnapA = new AbortController();
  let snapStarted = false;
  const snapA = readWithSnapshot({
    db: env.TOMATO_DB,
    lane: "user",
    accountScope: "race-acct",
    apiId: "API-133",
    tier: "F5",
    windowSec: 120,
    params: { view: "history" },
    forceRefresh: true,
    now: 1_700_001_000_000,
    signal: acSnapA.signal,
    fetcher: async () => {
      snapStarted = true;
      await snapGateA;
      return { value: { v: 1 }, meaningful: true, trace: ["API-133:0"] };
    },
  });
  await waitFor(() => snapStarted);
  acSnapA.abort();
  await expect(snapA).rejects.toMatchObject({ code: "INTERRUPTED" });

  const snapB = await readWithSnapshot({
    db: env.TOMATO_DB,
    lane: "user",
    accountScope: "race-acct",
    apiId: "API-133",
    tier: "F5",
    windowSec: 120,
    params: { view: "history" },
    forceRefresh: true,
    now: 1_700_001_001_000,
    fetcher: async () => ({
      value: { v: 2 },
      meaningful: true,
      trace: ["API-133:0"],
    }),
  });
  expect(snapB.value).toEqual({ v: 2 });
  releaseSnapA();
  await new Promise((r) => setTimeout(r, 30));
  const savedSnap = libDb
    .prepare(
      "SELECT payload_json FROM tomato_snapshots WHERE account_scope = 'race-acct'",
    )
    .get() as { payload_json: string };
  expect(JSON.parse(savedSnap.payload_json)).toEqual({ v: 2 });
});

it("P1-2: isolates singleflight entries per D1Database instance", async () => {
  const h1 = makeHarness();
  const h2 = makeHarness();
  let calls = 0;
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const run = (db: D1Database, id: number) =>
    readWithSnapshot({
      db,
      lane: "user",
      accountScope: "same-scope",
      apiId: "API-133",
      tier: "F5",
      windowSec: 120,
      params: { view: "history" },
      forceRefresh: true,
      now: 1_700_002_000_000,
      fetcher: async () => {
        calls++;
        await gate;
        return { value: { db: id }, meaningful: true, trace: [] };
      },
    });
  const p1 = run(h1.env.TOMATO_DB, 1);
  const p2 = run(h2.env.TOMATO_DB, 2);
  await waitFor(() => calls === 2);
  release();
  const [r1, r2] = (await Promise.all([p1, p2])) as any[];
  expect(r1.value).toEqual({ db: 1 });
  expect(r2.value).toEqual({ db: 2 });
  const c1 = h1.libDb
    .prepare(
      "SELECT payload_json FROM tomato_snapshots WHERE api_id = 'API-133'",
    )
    .all() as { payload_json: string }[];
  const c2 = h2.libDb
    .prepare(
      "SELECT payload_json FROM tomato_snapshots WHERE api_id = 'API-133'",
    )
    .all() as { payload_json: string }[];
  expect(c1.map((x) => JSON.parse(x.payload_json))).toEqual([{ db: 1 }]);
  expect(c2.map((x) => JSON.parse(x.payload_json))).toEqual([{ db: 2 }]);
});

it("P1-3: separates get_book(short_url) snapshot and singleflight keys by URL", async () => {
  const { env } = makeHarness();
  const url1 = "https://changdunovel.com/wap/share-v2.html?book_id=101";
  const url2 = "https://changdunovel.com/wap/share-v2.html?book_id=202";
  let calls = 0;
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const ctx = {
    db: env.TOMATO_DB,
    now: () => 1_700_003_000_000,
    api: {
      pub: {
        bookView: vi.fn(async (_view: string, opts: { url?: string }) => {
          calls++;
          await gate;
          const short =
            opts.url === url1 ? "https://t.cn/101" : "https://t.cn/202";
          return { data: { short_url: short }, trace: ["API-099:0"] };
        }),
      },
    },
  } as any;
  const p1 = handleGetBook(
    { view: "short_url", url: url1, force_refresh: true },
    ctx,
  );
  const p2 = handleGetBook(
    { view: "short_url", url: url2, force_refresh: true },
    ctx,
  );
  await waitFor(() => calls === 2);
  release();
  const [r1, r2] = (await Promise.all([p1, p2])) as any[];
  expect(calls).toBe(2);
  expect(r1.short_url).toBe("https://t.cn/101");
  expect(r2.short_url).toBe("https://t.cn/202");
});

it("P1-4 & enrich details: omits missing progress timestamp, rejects falsy code, and keeps valid chapter count", async () => {
  const { libDb, env } = makeHarness();
  const bidNoTs = "7300000000000000001";
  const bidHasTs = "7300000000000000002";
  const existingTs = 1_700_000_555_000;
  const ctx = {
    db: env.TOMATO_DB,
    now: () => 1_700_004_000_000,
    api: {
      usr: {
        progressList: vi
          .fn()
          .mockResolvedValueOnce({
            list: [
              { book_id: bidNoTs, item_id: "1", chapter_title: "第一章" },
              {
                book_id: bidHasTs,
                item_id: "2",
                chapter_title: "第二章",
                read_timestamp_ms: existingTs,
              },
            ],
            trace: [],
          })
          .mockResolvedValueOnce({
            list: [
              { book_id: bidHasTs, item_id: "2", chapter_title: "第二章" },
            ],
            trace: [],
          }),
        shelfList: vi.fn(async (kind: string) => {
          if (kind === "shelf") {
            return {
              json: {
                code: 0,
                data: {
                  book_shelf_info_all: [
                    {
                      book_id: bidNoTs,
                      modify_time: 1_700_009_000_000,
                      serial_count: 88,
                      creation_status: 0,
                    },
                    {
                      book_id: bidHasTs,
                      modify_time: 1_700_009_000_000,
                    },
                  ],
                },
              },
              trace: ["API-123:0"],
            };
          }
          return {
            json: {
              code: null,
              data: { detail_list: [] },
            },
            trace: [],
          };
        }),
      },
    },
  } as any;

  await handleGetProgress({ view: "all", force_refresh: true }, ctx);
  // Missing read_timestamp_ms must not overwrite an existing positive timestamp.
  await handleGetProgress({ view: "all", force_refresh: true }, ctx);

  const shelf1 = await handleListShelf(
    { view: "shelf", force_refresh: true },
    ctx,
  );
  const m1 = new Map<string, any>(shelf1.items.map((x: any) => [x.book_id, x]));
  expect("last_read_at" in m1.get(bidNoTs)).toBe(false);
  expect(m1.get(bidHasTs).last_read_at).toBe(
    new Date(existingTs).toISOString(),
  );
  // code: null must not write 24h negative-cache rows.
  expect(
    (
      libDb
        .prepare(
          "SELECT COUNT(*) AS n FROM tomato_snapshots WHERE api_id = 'API-130'",
        )
        .get() as { n: number }
    ).n,
  ).toBe(0);

  // API-130 returning serial_count: null or 0 must preserve API-123's 88.
  ctx.api.usr.shelfList = vi.fn(async (kind: string) => {
    if (kind === "shelf")
      return {
        json: {
          code: 0,
          data: {
            book_shelf_info_all: [{ book_id: bidNoTs, modify_time: 1 }],
          },
        },
        trace: ["API-123:0"],
      };
    return {
      json: {
        code: "0",
        data: {
          detail_list: [
            {
              book_id: bidNoTs,
              book_name: "好书",
              author_name: "好作者",
              serial_count: null,
            },
          ],
        },
      },
      trace: ["API-130:0"],
    };
  });
  const shelf2 = await handleListShelf(
    { view: "shelf", force_refresh: true },
    ctx,
  );
  expect(shelf2.items[0]).toMatchObject({
    book_id: bidNoTs,
    title: "好书",
    author: "好作者",
    serial_count: 88,
  });
});

it("P1-1: cancelled readWithSnapshot fetcher skips business-table D1 writes after a newer refresh", async () => {
  const { libDb, env } = makeHarness();
  const bookId = "7400000000000000001";
  let releaseA!: () => void;
  const gateA = new Promise<void>((r) => (releaseA = r));
  let calls = 0;

  const makeCtx = (signal?: AbortSignal) =>
    ({
      db: env.TOMATO_DB,
      now: () => 1_700_005_000_000,
      signal,
      api: {
        usr: {
          progressList: vi.fn(async () => {
            calls++;
            const n = calls;
            if (n === 1) {
              await gateA;
              return { list: ["111"], trace: ["API-140:0"] };
            }
            return { list: ["222"], trace: ["API-140:0"] };
          }),
        },
      },
    }) as any;

  const acA = new AbortController();
  const pA = handleGetProgress(
    { view: "read_chapters", book_id: bookId, force_refresh: true },
    makeCtx(acA.signal),
  );
  await waitFor(() => calls === 1);
  acA.abort();
  await expect(pA).rejects.toMatchObject({ code: "INTERRUPTED" });

  const rB = (await handleGetProgress(
    { view: "read_chapters", book_id: bookId, force_refresh: true },
    makeCtx(),
  )) as any;
  expect(rB.read_item_ids).toEqual(["222"]);

  releaseA();
  await new Promise((r) => setTimeout(r, 30));

  const chapters = libDb
    .prepare(
      "SELECT item_id FROM tomato_read_chapters WHERE book_id = ? ORDER BY item_id",
    )
    .all(bookId) as { item_id: string }[];
  expect(chapters.map((x) => x.item_id)).toEqual(["222"]);
  const snaps = libDb
    .prepare(
      "SELECT payload_json FROM tomato_snapshots WHERE api_id = 'API-140' AND entity_id = ?",
    )
    .all(bookId) as { payload_json: string }[];
  expect(snaps.map((x) => JSON.parse(x.payload_json))).toEqual([
    { ids: ["222"] },
  ]);
});
