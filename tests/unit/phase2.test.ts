import { policy } from "../../shared/policy";
import { oauth } from "./db";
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

it("excludes a disabled service from direct access, discovery and execution", async () => {
  const { db, DB } = fixture(),
    previous = policy.services;
  const waits: Promise<unknown>[] = [];
  const post = async (path: string, name: string, args: object) =>
    gateway.fetch(
      new Request("https://mcp.isok.dev" + path, {
        method: "POST",
        headers: { ...oauth(path), "MCP-Protocol-Version": "2025-11-25" },
        body: JSON.stringify({
          id: 1,
          jsonrpc: "2.0",
          method: "tools/call",
          params: { name, arguments: args },
        }),
      }),
      { DB } as Env,
      {
        waitUntil: (p: Promise<unknown>) => waits.push(p),
      } as unknown as ExecutionContext,
    );
  try {
    policy.services = { ...previous, files: { enabled: false } };
    expect((await post("/mcp/files", "list_files", {})).status).toBe(503);
    const page = await (
      await post("/mcp", "search_tools", { limit: 50 })
    ).json<{ result: { structuredContent: { items: { id: string }[] } } }>();
    const items = page.result.structuredContent.items;
    expect(items.length).toBeGreaterThan(0);
    expect(items.some((t) => t.id.startsWith("files."))).toBe(false);
    const targeted = await (
      await post("/mcp", "search_tools", { tool: "files.list_files" })
    ).json<{ result: { structuredContent: { total: number } } }>();
    expect(targeted.result.structuredContent.total).toBe(0);
    const result = await (
      await post("/mcp", "run_code", {
        code: "return await hub.files.list_files({})",
      })
    ).json<{ result: { isError: boolean; content: { text: string }[] } }>();
    expect(result.result.isError).toBe(true);
    expect(result.result.content[0]?.text).toMatch(
      /MAINTENANCE|UNKNOWN_TOOL|TOOL_NOT_ALLOWED/,
    );
  } finally {
    policy.services = previous;
    await Promise.all(waits);
    db.close();
  }
});
