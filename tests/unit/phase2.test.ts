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
import { preview, prune } from "../../gateway/logs";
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
            code: "return await hub.ai.echo({message:'av170001'})",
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
  if (!rows[0] || !rows[1]) throw Error("Missing trace rows");
  expect(rows[0]).toMatchObject({
    tool: "run_code",
    trace_id: trace,
    args_preview: "{}",
    parent_id: null,
  });
  expect(rows[1]).toMatchObject({
    tool: "echo",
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
  expect(db.prepare("SELECT * FROM call_logs").all()).toHaveLength(rows.length);
});
