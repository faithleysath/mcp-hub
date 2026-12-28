import { afterEach, expect, it, vi } from "vitest";
import gateway, { type Env } from "../../gateway/router";

afterEach(() => vi.unstubAllGlobals());
const ctx = { waitUntil: vi.fn() } as unknown as ExecutionContext;
const env = {
  DB: {},
  AI: {},
  FILES: {},
  LIBRARY: {},
  TOMATO_DB: {},
  TOMATO_RUNTIME: {},
  CREDENTIAL_ENC_KEY: "test",
  BILIBILI_ORIGIN_KEY: "test",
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
    ai: false,
    "tomato-novel": false,
    bilibili: false,
  });
  expect(probe).not.toHaveBeenCalled();
});
it.each([true, false])(
  "caches the bounded origin probe (%s) and returns only booleans",
  async (ok) => {
    let cached: Response | undefined;
    const probe = vi.fn(async () => {
      if (!ok) throw Error("private origin failure");
      return Response.json({ ok: true });
    });
    vi.stubGlobal("fetch", probe);
    vi.stubGlobal("caches", {
      default: {
        match: async () => cached,
        put: async (_: string, r: Response) => {
          cached = r;
        },
      },
    });
    for (let i = 0; i < 2; i++)
      expect(await (await request()).json()).toEqual({
        "netease-music": true,
        files: true,
        ai: true,
        "tomato-novel": true,
        bilibili: ok,
      });
    expect(probe).toHaveBeenCalledTimes(1);
    expect(probe).toHaveBeenCalledWith(
      "https://bili-origin.isok.dev/health",
      expect.objectContaining({
        signal: expect.any(AbortSignal),
        redirect: "manual",
      }),
    );
    expect(cached?.headers.get("cache-control")).toContain("max-age=45");
  },
);
