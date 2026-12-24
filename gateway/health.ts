import { services, type ServiceSlug } from "../shared/services";
import type { Env } from "./env";
import { remote } from "./adapters/bilibili";
import { runtime } from "./policy/runtime";
import { musicHealth } from "./adapters/netease";
const probes: Record<
  ServiceSlug,
  (env: Env, signal: AbortSignal) => Promise<Response>
> = {
  "tomato-novel": (env, signal) =>
    env.TOMATO_NOVEL.fetch(new Request("https://internal/health", { signal })),
  bilibili: (env, signal) => remote(signal, env.BILIBILI_ORIGIN_KEY),
  "netease-music": (_, signal) => musicHealth(signal),
};
async function probe(env: Env) {
  const config = await runtime(env.DB);
  return Promise.all(
    services.map(async (e) => {
      const state = config.services[e.slug];
      const slug = e.slug;
      if (state?.enabled === false)
        return {
          slug,
          status: "maintenance",
          maintenanceMessage: state.maintenanceMessage,
          ok: true,
        };
      try {
        const signal = AbortSignal.timeout(5000);
        const r = await probes[slug](env, signal);
        if (r.ok && (await r.json<{ ok: boolean }>()).ok === true)
          return { slug, status: "online", ok: true };
      } catch {}
      return { slug, status: "degraded", ok: false };
    }),
  );
}
export async function health(env: Env) {
  return Response.json(
    Object.fromEntries((await probe(env)).map((s) => [s.slug, s])),
  );
}
