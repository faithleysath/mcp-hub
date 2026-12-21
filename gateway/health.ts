import { services } from "../shared/services";
import type { Env } from "./env";
import { remote } from "./adapters/bilibili";
import { runtime } from "./policy/runtime";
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
        const r =
          e.kind === "service"
            ? await env[e.binding].fetch(
                new Request("https://internal/health", { signal }),
              )
            : e.kind === "remote"
              ? await remote(signal, env.BILIBILI_ORIGIN_KEY)
              : Response.json({ ok: true });
        if (r.ok && (await r.json<{ ok: boolean }>()).ok === true)
          return { slug, status: "online", ok: true };
      } catch {}
      return { slug, status: "degraded", ok: false };
    }),
  );
}
let snapshot:
  { db: D1Database; until: number; rows: ReturnType<typeof probe> } | undefined;
export async function health(env: Env, path: string) {
  const live = path === "/health";
  if (
    live ||
    !snapshot ||
    snapshot.db !== env.DB ||
    snapshot.until <= Date.now()
  )
    snapshot = { db: env.DB, until: Date.now() + 15000, rows: probe(env) };
  const services = await snapshot.rows,
    ok = services.every((s) => s.ok);
  return Response.json(
    live
      ? { ok, services }
      : Object.fromEntries(services.map((s) => [s.slug, s])),
    {
      status: live && !ok ? 503 : 200,
      headers: { "Cache-Control": live ? "no-store" : "public,max-age=15" },
    },
  );
}
