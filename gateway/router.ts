import { prune } from "./logs";
import { catalog } from "../catalog";
import { hub } from "./codemode";
import type { Env } from "./env";
import { oauth, cleanup } from "./oauth/http";
import { rpc } from "./mcp/http";

export type { Env } from "./env";
export default {
  async scheduled(_event: ScheduledController, env: Env) {
    await cleanup(env.DB);
    await prune(env.DB);
  },
  async fetch(r: Request, env: Env, ctx: ExecutionContext) {
    const path = new URL(r.url).pathname;
    if (
      ["/authorize", "/token", "/register", "/revoke"].includes(path) ||
      path.startsWith("/.well-known/")
    )
      return oauth(r, env);
    if (path === "/health")
      return Response.json(
        { ok: true },
        { headers: { "Cache-Control": "no-store" } },
      );
    if (
      path.startsWith("/auth/") ||
      path === "/api/me" ||
      path.startsWith("/api/me/") ||
      path.startsWith("/api/debug/")
    ) {
      const { platform } = await import("./account/routes");
      return platform(r, env, ctx);
    }
    if (path === "/mcp") return rpc(r, env, ctx, hub);
    const entry = catalog.find((e) => path === "/mcp/" + e.slug);
    return entry
      ? rpc(r, env, ctx, entry)
      : new Response(null, {
          status: 404,
          headers: {
            "Cache-Control": "private, no-store",
            ...(path.startsWith("/mcp/")
              ? { "X-Trace-Id": crypto.randomUUID() }
              : {}),
          },
        });
  },
};
