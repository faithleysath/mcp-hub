import { services, type ServiceSlug } from "../shared/services";
import type { Env } from "./env";
import { remote } from "./adapters/bilibili";
import { runtime } from "./policy/runtime";
import { musicHealth } from "./adapters/netease";
import { upstreams } from "../shared/models";
import { hasBucket, storage } from "./policy/files";
const probes: Record<
  ServiceSlug | (typeof upstreams)[number],
  (env: Env, signal: AbortSignal) => Promise<Response>
> = {
  "tomato-novel": (env, signal) =>
    env.TOMATO_NOVEL.fetch(new Request("https://internal/health", { signal })),
  files: async (env) => Response.json({ ok: hasBucket(env) }),
  ai: async (env) =>
    Response.json({ ok: !!env.AI || !!env.ELEVENLABS_API_KEY }),
  r2: async (env) =>
    Response.json({
      ok:
        hasBucket(env) &&
        !!env.R2_ACCOUNT_ID &&
        !!env.R2_ACCESS_KEY_ID &&
        !!env.R2_SECRET_ACCESS_KEY,
    }),
  workers_ai: async (env) => Response.json({ ok: !!env.AI }),
  elevenlabs: async (env) => Response.json({ ok: !!env.ELEVENLABS_API_KEY }),
  hk_media: async (env, signal) =>
    !env.BILIBILI_ORIGIN_KEY
      ? Response.json({ ok: false })
      : fetch("https://bili-origin.isok.dev/internal/health", {
          signal,
          redirect: "manual",
          headers: {
            Authorization:
              "Basic " + btoa("gateway:" + env.BILIBILI_ORIGIN_KEY),
          },
        }),
  bilibili: (env, signal) => remote(signal, env.BILIBILI_ORIGIN_KEY),
  "netease-music": (_, signal) => musicHealth(signal),
};
async function probe(env: Env) {
  const config = await runtime(env.DB);
  return Promise.all(
    [...services.map((e) => e.slug), ...upstreams].map(async (slug) => {
      const start = Date.now();
      if (
        config.services[slug as ServiceSlug]?.enabled === false ||
        config.upstreams[slug as (typeof upstreams)[number]] === false
      )
        return {
          slug,
          status: "maintenance",
          latency_ms: 0,
          ok: true,
        };
      try {
        const signal = AbortSignal.timeout(5000);
        const r = await probes[slug](env, signal);
        if (r.ok && (await r.json<{ ok: boolean }>()).ok === true)
          return {
            slug,
            status: "online",
            latency_ms: Date.now() - start,
            ok: true,
          };
      } catch {}
      return {
        slug,
        status: "degraded",
        latency_ms: Date.now() - start,
        ok: false,
      };
    }),
  );
}
export async function health(env: Env) {
  const rows = await probe(env);
  const latest = await env.DB.prepare(
    "SELECT provider,status,max(created_at) created_at FROM usage_events WHERE provider IN ('workers_ai','elevenlabs') AND status!='started' AND created_at>? GROUP BY provider",
  )
    .bind(Date.now() - 86400000)
    .all<{ provider: string; status: string; created_at: number }>();
  return Response.json({
    ...Object.fromEntries(
      rows.map((s) => {
        const last = latest.results.find((r) => r.provider === s.slug);
        return [
          s.slug,
          last
            ? { ...s, last_status: last.status, last_at: last.created_at }
            : s,
        ];
      }),
    ),
    storage: await storage(env.DB),
  });
}
