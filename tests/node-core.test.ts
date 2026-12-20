import { it, expect, vi } from "vitest";
import { execFile, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { once } from "node:events";
import {
  bridge,
  loopback,
  open,
  seal,
  retry,
  vault,
} from "../packages/node-core/index";
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  execFile: vi.fn(),
}));
vi.mock("node:os", async (original) => ({
  ...(await original<typeof import("node:os")>()),
  homedir: () => "/tmp/mcp-hub-v1b/mock-home",
}));
it("rejects overlong macOS keychain lines before starting security", async () => {
  vi.stubGlobal(
    "process",
    Object.create(process, { platform: { value: "darwin" } }),
  );
  try {
    await expect(vault("set", "SESSDATA=" + "x".repeat(3100))).rejects.toThrow(
      "4095",
    );
    expect(execFile).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});
it("mounts only selected stdio tools, and restricts host and reconnect", async () => {
  const script = `require("readline").createInterface({input:process.stdin}).on("line",line=>{
 const {method,id}=JSON.parse(line);
 if(id)console.log(JSON.stringify({jsonrpc:"2.0",id,result:method==="initialize"?{protocolVersion:"2025-11-25"}:method==="tools/list"?{tools:["ok","other"].map(name=>({name,inputSchema:{type:"object"}}))}:{content:[{type:"text",text:"ok"}]}}))
 })`;
  const m = {
      id: "local",
      target: [process.execPath, "-e", script],
      tools: ["ok"],
    },
    signal = new AbortController().signal;
  expect(await bridge(m, signal)).toMatchObject([{ name: "local__ok" }]);
  expect(await bridge(m, signal, { name: "ok", args: {} })).toMatchObject({
    content: [{ text: "ok" }],
  });
  await expect(
    bridge(m, signal, { name: "other", args: {} }),
  ).rejects.toThrow();
  for (const url of [
    "http://10.0.0.1",
    "http://localhost.invalid",
    "https://localhost",
  ])
    expect(() => loopback(url)).toThrow();
  expect([4009, 4003, 1006].map(retry)).toEqual([false, false, true]);
});
it("propagates HTTP cancellation and session id", async () => {
  const control = new AbortController();
  let cancelled = false;
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const part of req) raw += part;
    const { id, method } = JSON.parse(raw);
    if (method === "initialize") {
      res.setHeader("Mcp-Session-Id", "local");
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id,
          result: { protocolVersion: "2025-11-25" },
        }),
      );
      return;
    }
    if (method === "tools/call") {
      control.abort();
      return;
    }
    if (method === "notifications/cancelled")
      cancelled = req.headers["mcp-session-id"] === "local";
    res.writeHead(202);
    res.end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const addr = server.address() as { port: number };
    await expect(
      bridge(
        { id: "a", tools: ["ok"], target: "http://localhost:" + addr.port },
        control.signal,
        { name: "ok", args: {} },
      ),
    ).rejects.toThrow();
    await expect.poll(() => cancelled).toBe(true);
  } finally {
    server.close();
  }
});
it("CLI config stays private and encrypted fallback authenticates", () => {
  mkdirSync("/tmp/mcp-hub-v1b", { recursive: true });
  const dir = mkdtempSync("/tmp/mcp-hub-v1b/cli-");
  try {
    const cli = (...args: string[]) =>
      spawnSync(process.execPath, ["packages/cli/index.ts", ...args], {
        env: { ...process.env, HOME: dir },
        encoding: "utf8",
      });
    expect(cli("mount", "add", "a", "ok", "http://localhost:8000").status).toBe(
      0,
    );
    expect(cli("mount", "list").stdout).toContain("a ok");
    expect(statSync(dir + "/.mcp-hub/mounts.json").mode & 511).toBe(384);
    expect(cli("mount", "remove", "a").status).toBe(0);
    const data = seal("fixture", "local");
    expect(open(data, "local")).toBe("fixture");
    data[29] ^= 1;
    expect(() => open(data, "local")).toThrow();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
