import { policy } from "../../shared/policy";
import { readFileSync } from "node:fs";
vi.mock("../../gateway/codemode/wasm", () => ({
  default: Reflect.construct(WebAssembly.Module, [
    readFileSync(
      "node_modules/@jitl/quickjs-wasmfile-release-sync/dist/emscripten-module.wasm",
    ),
  ]),
}));
import { it, expect, vi } from "vitest";
import { fixture, auth } from "./db";
import gateway, { type Env } from "../../gateway/router";
import { preview, prune, recorder } from "../../gateway/logs";
import { transcribe } from "../../gateway/features/scribe";
import { runAI } from "../../gateway/policy/ai";
it("batches root and child calls with independent IDs, redacted arguments and trace navigation", async () => {
  const { db, DB } = fixture(),
    env = { DB } as Env;
  const waits: Promise<unknown>[] = [];
  const ctx = {
    waitUntil: (p: Promise<unknown>) => waits.push(p),
  } as unknown as ExecutionContext;
  const r = await gateway.fetch(
    new Request("https://mcp.isok.dev/mcp", {
      method: "POST",
      headers: auth,
      body: JSON.stringify({
        jsonrpc: "2.0",
        method: "tools/call",
        id: 1,
        params: {
          name: "run_code",
          arguments: {
            code: "return await hub.bilibili.resolve_link({input:'av170001'})",
          },
        },
      }),
    }),
    env,
    ctx,
  );
  const trace = r.headers.get("X-Trace-Id");
  expect(trace).toBeTruthy();
  await Promise.all(waits);
  const rows = db.prepare("SELECT * FROM call_logs ORDER BY parent_id").all();
  expect(rows).toHaveLength(2);
  expect(rows[0]).toMatchObject({
    tool: "run_code",
    trace_id: trace,
    args_preview: "{}",
    parent_id: null,
  });
  expect(rows[1]).toMatchObject({
    tool: "resolve_link",
    trace_id: trace,
    parent_id: rows[0].id,
    args_preview: "{}",
  });
  expect(new Set([trace, rows[0].id, rows[1].id]).size).toBe(3);
  expect(
    preview({
      limit: 4,
      book_id: "123",
      code: "abc",
      cookie: "s",
      url: "https://example.org/?token=s",
      content: "abc",
      video: "blob:",
    }),
  ).toBe('{"limit":4,"book_id":"123"}');
  db.exec("UPDATE call_logs SET created_at=0");
  await prune(DB);
  expect(db.prepare("SELECT * FROM call_logs").all()).toHaveLength(0);
});
it("persists started before speech submission and does not retry unknown outcomes; daily totals only use measured units", async ({
  onTestFinished,
}) => {
  const { db, DB } = fixture();
  const env = {
    DB,
    trace: { trace_id: "t", call_id: "c" },
    AI: {
      run: async () => ({ usage: { prompt_tokens: 20, completion_tokens: 5 } }),
    },
  } as unknown as Env;
  const send = vi.fn(async () => {
    expect(db.prepare("SELECT status FROM usage_events").get()?.status).toBe(
      "started",
    );
    throw Error("offline");
  });
  vi.stubGlobal("fetch", send);
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  await expect(
    transcribe(
      "fixture",
      new Uint8Array(),
      "auto",
      [],
      0,
      60,
      new AbortController().signal,
      env,
    ),
  ).rejects.toMatchObject({ retryable: false });
  expect(send).toHaveBeenCalledOnce();
  expect(
    db.prepare("SELECT status,units FROM usage_events").get(),
  ).toMatchObject({ status: "unknown", units: null });
  await runAI(env, policy.models.summary, {});
  await runAI(env, policy.models.summary, {});
  expect(
    db.prepare("SELECT * FROM usage_daily WHERE provider='workers_ai'").get(),
  ).toMatchObject({
    unit_type: "tokens",
    units: 50,
    call_count: 2,
    estimated_usd: null,
  });
  db.exec("UPDATE usage_daily SET day='2000-01-01'");
  await prune(DB);
  expect(db.prepare("SELECT * FROM usage_daily").all()).toHaveLength(0);
});

it("preserves completed speech and call results when accounting fails, but requires started", async ({
  onTestFinished,
}) => {
  const { db, DB } = fixture();
  const env = { DB, trace: { trace_id: "t", call_id: "c" } } as Env;
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => {
    log.mockRestore();
    vi.unstubAllGlobals();
  });
  const send = vi.fn(async () => {
    expect(db.prepare("SELECT status FROM usage_events").get()?.status).toBe(
      "started",
    );
    return Response.json({
      text: "ok",
      words: [{ type: "word", text: "ok", start: 0, end: 1 }],
    });
  });
  vi.stubGlobal("fetch", send);
  db.exec(
    "CREATE TRIGGER fail_daily BEFORE INSERT ON usage_daily BEGIN SELECT RAISE(ABORT,'offline'); END",
  );
  const speak = () =>
    transcribe(
      "test",
      new Uint8Array(),
      "auto",
      [],
      0,
      60,
      AbortSignal.timeout(5000),
      env,
    );
  await expect(speak()).resolves.toEqual([{ start: 0, end: 1, text: "ok" }]);
  expect(log).toHaveBeenCalledWith(
    "Usage completion failed",
    "elevenlabs",
    "ok",
  );
  db.exec("DROP TABLE usage_events");
  await expect(speak()).rejects.toThrow();
  expect(send).toHaveBeenCalledOnce();
  const waits: Promise<unknown>[] = [];
  const rec = recorder(
    DB,
    {
      waitUntil: (p: Promise<unknown>) => waits.push(p),
    } as unknown as ExecutionContext,
    "/mcp",
    "t",
  );
  vi.spyOn(DB, "batch").mockRejectedValueOnce(Error("offline"));
  const call = rec.begin(
    "hub",
    "run_code",
    {},
    { kind: "oauth", label: "test", id: "id" },
  );
  const result = await rec.annotate(
    Response.json({ result: { ok: true } }),
    call,
  );
  await Promise.all(waits);
  expect(await result.json()).toEqual({ result: { ok: true } });
  expect(log).toHaveBeenCalledWith("Call log batch failed");
});

it("does not retry run_code if its deadline expires after speech submission", async ({
  onTestFinished,
}) => {
  const { db, DB } = fixture();
  const env = (await import("./private-audio")).audioFixture(DB);
  const deadline = new AbortController(),
    timeout = AbortSignal.timeout;
  const timer = vi
    .spyOn(AbortSignal, "timeout")
    .mockImplementation((ms) => (ms === 60000 ? deadline.signal : timeout(ms)));
  onTestFinished(() => {
    timer.mockRestore();
    vi.unstubAllGlobals();
  });
  const speech = vi.fn(async () => {
    deadline.abort(new DOMException("Timeout", "TimeoutError"));
    throw deadline.signal.reason;
  });
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.endsWith("/speech-to-text")) return speech();
    return Response.json({ duration: 120, data: "YQ==" });
  });
  const waits: Promise<unknown>[] = [];
  const res = await gateway.fetch(
    new Request("https://mcp.isok.dev/mcp", {
      method: "POST",
      headers: auth,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "run_code",
          arguments: {
            code: `return await hub.ai.transcribe_audio({file_id:'${env.file_id}',start_sec:63,duration_sec:42})`,
          },
        },
      }),
    }),
    env,
    {
      waitUntil: (p: Promise<unknown>) => waits.push(p),
    } as unknown as ExecutionContext,
  );
  await Promise.all(waits);
  expect(speech).toHaveBeenCalledOnce();
  expect(
    db
      .prepare("SELECT status FROM usage_events WHERE provider='elevenlabs'")
      .get()?.status,
  ).toBe("unknown");
  expect(
    JSON.parse((await res.json<any>()).result.content[0].text),
  ).toMatchObject({
    code: "TIMEOUT",
    retryable: false,
    receipt: {
      started: 1,
      unconfirmed: 1,
      calls: [
        {
          tool: "ai.transcribe_audio",
          status: "unconfirmed",
          code: "TIMEOUT",
        },
      ],
    },
  });
});
