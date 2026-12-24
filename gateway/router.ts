import { download, missing } from "./download";
import { downloadOrigin, cleanFiles } from "./policy/files";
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
    await cleanFiles(env);
  },
  async fetch(r: Request, env: Env, ctx: ExecutionContext) {
    const { pathname: path, origin, hostname } = new URL(r.url);
    if (
      hostname === new URL(downloadOrigin(env)).hostname ||
      hostname === "dl.isok.dev"
    ) {
      if (origin !== downloadOrigin(env)) return missing();
      if (!["GET", "HEAD"].includes(r.method)) return missing();
      if (path === "/health")
        return new Response(r.method === "HEAD" ? null : '{"ok":true}', {
          headers: {
            "Content-Type": "application/json",
            "Cache-Control": "no-store",
          },
        });
      if (!path.startsWith("/d/")) return missing();
      return download(r, env, path.slice(3)).catch(missing);
    }
    if (path.startsWith("/d/")) return missing();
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
    if (
      origin === "https://mcp.isok.dev" &&
      !entry &&
      !/^\/(mcp|api|auth)(\/|$)/.test(path) &&
      env.ASSETS
    )
      return env.ASSETS.fetch(r);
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
