import { it, expect, vi } from "vitest";
import { health } from "../../gateway/health";
import type { Env } from "../../gateway/env";
it("reuses completed probes, skips maintenance and rejects degraded readiness", async () => {
  const music = vi.fn(async () =>
    Response.json({ code: 200, data: { showKeyword: "热搜" } }),
  );
  vi.stubGlobal("fetch", music);
  const probe = vi.fn(async () => Response.json({ ok: false }));
  const env = {
    DB: {
      prepare: () => ({
        all: async () => ({
          results: [
            {
              key: "services",
              value_json: JSON.stringify({ bilibili: { enabled: false } }),
            },
          ],
        }),
      }),
    },
    TOMATO_NOVEL: { fetch: probe },
  } as unknown as Env;
  const a = await health(env, "/api/services");
  const b = await health(env, "/api/services");
  expect(probe).toHaveBeenCalledOnce();
  expect(a.status).toBe(200);
  expect(b.headers.get("Cache-Control")).toContain("15");
  expect(await a.json()).toMatchObject({
    "netease-music": { status: "online" },
    bilibili: { status: "maintenance" },
    "tomato-novel": { status: "degraded" },
  });
  expect((await health(env, "/health")).status).toBe(503);
  probe.mockResolvedValue(Response.json({ ok: true }));
  expect((await health(env, "/health")).status).toBe(200);
  expect(music).toHaveBeenCalledOnce();
  vi.unstubAllGlobals();
});
