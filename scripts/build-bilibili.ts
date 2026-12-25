import catalog from "../catalog/tools.json" with { type: "json" };
const tools = catalog.filter((t) => t.service === "bilibili");
import { statSync } from "node:fs";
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
const size = statSync(outfile).size;
assert.ok(size < 4 * 1024 * 1024);
console.log("bundle bytes", size);
for (const media of ["0", "1"]) {
  const app = spawn(process.execPath, [outfile, "--smoke"], {
    env: { ...process.env, BILI_MEDIA: media },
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
    const health = await fetch(
      url + (media === "1" ? "/internal/health" : "/health"),
    );
    assert.equal(health.status, 200);
    assert.deepEqual(
      Buffer.from(await health.arrayBuffer()),
      Buffer.from('{"ok":true}'),
    );
    console.log("BILI_MEDIA=" + media + " health bytes OK");
    if (media === "1") continue;
    for (const method of ["initialize", "tools/list", "tools/call"]) {
      const res = await fetch(url + "/mcp", {
        method: "POST",
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method,
          params: { name: "get_video", arguments: { video: "invalid" } },
        }),
      });
      const { result } = (await res.json()) as any;
      if (method === "initialize")
        assert.equal(result.protocolVersion, "2025-11-25");
      if (method === "tools/list")
        assert.equal(result.tools.length, tools.length);
      if (method === "tools/call")
        assert.equal(
          JSON.parse(result.content[0].text).code,
          "INVALID_ARGUMENTS",
        );
    }
    console.log("bundle offline smoke OK: tools, argument validation");
  } finally {
    app.kill();
  }
}
