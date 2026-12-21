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
