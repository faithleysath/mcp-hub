import { afterEach, expect, it, vi } from "vitest";
import gateway, { type Env } from "../../gateway/router";

afterEach(() => vi.unstubAllGlobals());
const ctx = { waitUntil: vi.fn() } as unknown as ExecutionContext;
const env = {
  DB: {},
  FILES: {},
  LIBRARY: {},
  TOMATO_DB: {},
  TOMATO_RUNTIME: {},
  CREDENTIAL_ENC_KEY: "test",
} as unknown as Env;
function request(
  path = "/api/status",
  bindings = env,
  method = "GET",
  host = "mcp.isok.dev",
) {
  return gateway.fetch(
    new Request("https://" + host + path, { method }),
    bindings,
    ctx,
  );
}
it("keeps liveness local, status read-only and the download host isolated", async () => {
  const probe = vi.fn();
  vi.stubGlobal("fetch", probe);
  expect(await (await request("/health")).json()).toEqual({ ok: true });
  expect((await request("/api/status", env, "POST")).status).toBe(405);
  expect((await request("/api/status", env, "GET", "dl.isok.dev")).status).toBe(
    404,
  );
  expect(
    await (await request("/api/status", { DB: env.DB } as Env)).json(),
  ).toEqual({
    "netease-music": true,
    files: false,
    ai: true,
    "tomato-novel": false,
    bilibili: true,
  });
  expect(probe).not.toHaveBeenCalled();
});
it("reports all five services from local bindings without outbound probes", async () => {
  const probe = vi.fn();
  vi.stubGlobal("fetch", probe);
  const res = await request();
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(await res.json()).toEqual({
    "tomato-novel": true,
    files: true,
    ai: true,
    bilibili: true,
    "netease-music": true,
  });
  expect(probe).not.toHaveBeenCalled();
});
