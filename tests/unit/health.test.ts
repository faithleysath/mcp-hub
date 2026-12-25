import { policy } from "../../shared/policy";
import { it, expect, vi } from "vitest";
import { health } from "../../gateway/health";
import type { Env } from "../../gateway/env";
it("skips maintenance and reports degraded probes", async ({
  onTestFinished,
}) => {
  vi.spyOn(policy, "services", "get").mockReturnValue({
    bilibili: { enabled: false },
  });
  onTestFinished(() => {
    vi.restoreAllMocks();
  });
  const music = vi.fn(async () =>
    Response.json({ code: 200, data: { showKeyword: "热搜" } }),
  );
  vi.stubGlobal("fetch", music);
  const probe = vi.fn(async () => Response.json({ ok: false }));
  const env = {
    DB: {
      prepare: () => ({
        bind: () => ({ all: async () => ({ results: [] }) }),
        first: async () => null,
      }),
    },
    TOMATO_NOVEL: { fetch: probe },
  } as unknown as Env;
  const a = await health(env);
  expect(probe).toHaveBeenCalledOnce();
  expect(a.status).toBe(200);
  expect(await a.json()).toMatchObject({
    "netease-music": { status: "online" },
    bilibili: { status: "maintenance" },
    "tomato-novel": { status: "degraded" },
  });
  expect(music).toHaveBeenCalledOnce();
  vi.unstubAllGlobals();
});
