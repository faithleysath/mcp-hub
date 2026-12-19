import { build } from "esbuild";
import { spawn } from "node:child_process";
import { once } from "node:events";
import assert from "node:assert/strict";
const outfile = "build/bilibili.cjs";
await build({
  entryPoints: ["servers/bilibili/main.ts"],
  outfile,
  platform: "node",
  target: "node24",
  bundle: true,
  format: "cjs",
  loader: { ".wasm": "binary" },
  define: { "import.meta.url": JSON.stringify("file:///bilibili.cjs") },
  minify: true,
});
const app = spawn(process.execPath, [outfile, "--smoke"], {
  timeout: 12000,
  stdio: ["ignore", "pipe", "inherit"],
});
try {
  const port = await Promise.race([
    once(app.stdout, "data").then(([d]) => String(d).trim()),
    once(app, "exit").then(() => {
      throw Error("startup failed");
    }),
  ]);
  const url = "http://127.0.0.1:" + port;
  assert.equal((await fetch(url + "/health")).status, 200);
  for (const method of ["initialize", "tools/list", "tools/call"]) {
    const res = await fetch(url + "/mcp", {
      method: "POST",
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method,
        params: { name: "bili_resolve", arguments: { input: "av170001" } },
      }),
    });
    const { result } = (await res.json()) as any;
    if (method === "initialize")
      assert.equal(result.protocolVersion, "2025-11-25");
    if (method === "tools/list") assert.equal(result.tools.length, 15);
    if (method === "tools/call")
      assert.equal(result.structuredContent.aid, "170001");
  }
  console.log("bundle offline smoke OK");
} finally {
  app.kill();
}
