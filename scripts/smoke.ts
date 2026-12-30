import assert from "node:assert/strict";
import { catalog } from "../catalog/index.ts";
export async function smoke(
  base = process.env.SMOKE_BASE ?? "https://mcp.isok.dev",
  dl = "https://dl.isok.dev",
) {
  const expectedOrigin = new URL(base).origin;
  for (const host of [base, dl]) {
    const health = await fetch(host + "/health", { redirect: "error" });
    assert.equal(health.status, 200, host);
    assert.deepEqual(await health.json(), { ok: true });
  }
  let asset: string | undefined;
  for (const path of [
    "/",
    "/account",
    "/servers",
    ...catalog.map((e) => "/servers/" + e.slug),
  ]) {
    const page = await fetch(base + path);
    assert.equal(page.status, 200, path);
    const html = await page.text();
    assert.match(html, /<main/);
    if (path === "/")
      asset = html.match(/src="(\/assets\/main\.[a-f0-9]{16}\.js)"/)?.[1];
  }
  assert.ok(asset, "Missing fingerprinted main script");
  const script = await fetch(base + asset, { redirect: "error" });
  assert.equal(script.status, 200, asset);
  const mediaType = (script.headers.get("Content-Type") ?? "")
    .split(";")[0]
    ?.trim()
    .toLowerCase();
  assert.ok(
    mediaType === "text/javascript" || mediaType === "application/javascript",
    `Unexpected JS Content-Type for ${asset}: ${mediaType ?? ""}`,
  );
  for (const path of ["/", "/account", "/mcp", asset])
    assert.equal(
      (await fetch(dl + path, { redirect: "manual" })).status,
      404,
      path,
    );
  for (const path of ["/mcp", ...catalog.map((e) => "/mcp/" + e.slug)]) {
    const r = await fetch(base + path, {
      method: "POST",
      redirect: "error",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    assert.equal(r.status, 401, path);
    assert.equal(
      r.headers.get("WWW-Authenticate"),
      `Bearer resource_metadata="${expectedOrigin}/.well-known/oauth-protected-resource${path}", scope="mcp:use"`,
    );
  }
}
if (import.meta.main) await smoke();
