import { runtime } from "./policy/runtime";
import { edgeCache } from "./adapters/cache";
import { catalog } from "../catalog";

import { admin } from "./admin/http";

import { hub } from "./codemode";
import { usage } from "./features/usage";

import { web } from "./features/feedback";

import type { Env } from "./env";
import { rpc } from "./mcp/http";
import { health } from "./health";
export { HubLedger } from "./policy/ledger";
export type { Env } from "./env";
export default {
  async fetch(r: Request, env: Env, ctx: ExecutionContext) {
    const path = new URL(r.url).pathname;
    if (
      [
        "/health",
        "/api/services",
        "/api/feedback/quota",
        "/api/pricing",
      ].includes(path) &&
      !(
        await env.EDGE_IP_GUARD.limit({
          key: r.headers.get("CF-Connecting-IP") || "127.0.0.1",
        })
      ).success
    )
      return new Response(null, {
        status: 429,
        headers: { "Retry-After": "60" },
      });
    if (path === "/api/pricing") {
      if (r.method !== "GET") return new Response(null, { status: 405 });
      const key = "https://mcp.isok.dev/api/pricing",
        cache = edgeCache();
      const hit = await cache.match(key);
      if (hit) return hit;
      const { prices, ipLimit, overrides } = await runtime(env.DB);
      const res = Response.json(
        { prices, ipLimit, overrides },
        { headers: { "Cache-Control": "public, max-age=60" } },
      );
      ctx.waitUntil(cache.put(key, res.clone()).catch(() => {}));
      return res;
    }
    if (
      path.startsWith("/auth/") ||
      path === "/api/me" ||
      path.startsWith("/api/me/")
    ) {
      const { platform } = await import("./account/routes");
      return platform(r, env);
    }
    if (path === "/api/usage") return usage(r, env, ctx);
    if (path === "/mcp" || /^\/mcp\/c\/[^/]+$/.test(path))
      return rpc(r, env, ctx, hub);
    if (path === "/api/feedback" || path === "/api/feedback/quota")
      return web(r, env);
    if (path === "/health" || path === "/api/services")
      return health(env, path);
    if (path.startsWith("/admin") || path.startsWith("/api/admin"))
      return admin(r, env);
    const entry = catalog.find((e) => path === "/mcp/" + e.slug);
    return entry
      ? rpc(r, env, ctx, entry)
      : new Response(null, {
          status: 404,
          headers: { "Cache-Control": "private, no-store" },
        });
  },
};
