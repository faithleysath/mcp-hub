import { maintenance } from "./adapters/netease-music";
import { cleanExpiredAuthSessions } from "./policy/app-accounts";
import { ready } from "./adapters";
import { pageHeaders, publicCsp } from "../shared/security";
import { download, missing } from "./download";
import { downloadOrigin, cleanFiles } from "./policy/files";
import { prune } from "./logs";
import { catalog } from "../catalog";
import { hub } from "./codemode";
import type { Env } from "./env";
import { oauth, cleanup } from "./oauth/http";
import { external } from "./mcp/runtime";
import { lookup, slugSchema } from "./upstreams/model";
import { session, origin as site } from "./account/identity";
import { rpc } from "./mcp/http";
import { tomatoRuntimeStub } from "./adapters/tomato/rpc-types";

export type { Env } from "./env";
export default {
  async scheduled(_event: ScheduledController, env: Env) {
    const tasks = {
      oauth: () => cleanup(env.DB),
      logs: () => prune(env.DB),
      files: () => cleanFiles(env),
      Tomato: async () => {
        if (env.TOMATO_RUNTIME)
          await tomatoRuntimeStub(env.TOMATO_RUNTIME).reconcileFromCron();
      },
      sessions: () => cleanExpiredAuthSessions(env.DB),
      ...maintenance,
    };
    let failed = false;
    for (const [name, run] of Object.entries(tasks)) {
      try {
        await run(env);
      } catch {
        console.error(name + " hourly maintenance failed");
        if (["oauth", "logs", "files"].includes(name)) failed = true;
      }
    }
    if (failed) throw Error("Hourly maintenance failed");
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
    if (path === "/api/status") {
      if (r.method !== "GET")
        return new Response(null, { status: 405, headers: { Allow: "GET" } });
      const status = Object.fromEntries(
        catalog.map(({ slug }) => [slug, ready(slug, env)]),
      );
      return Response.json(status, {
        headers: { "Cache-Control": "no-store" },
      });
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
      path.startsWith("/api/me/")
    ) {
      const { platform } = await import("./account/routes");
      return platform(r, env, ctx);
    }
    if (path === "/mcp") return rpc(r, env, ctx, hub);
    const entry = catalog.find((e) => path === "/mcp/" + e.slug);
    const slug = path.split("/")[2] ?? "";
    if (!entry && origin === site && slugSchema.safeParse(slug).success) {
      if (path === "/mcp/" + slug) {
        const row = await lookup(env.DB, slug);
        if (row) return rpc(r, env, ctx, external(row));
      }
      if (path === "/servers/" + slug && r.method === "GET" && env.ASSETS) {
        const owner = await session(r, env);
        if (!owner || !(await lookup(env.DB, slug))) return missing();
        const page = await env.ASSETS.fetch(site + "/servers");
        const headers = new Headers({
          ...pageHeaders,
          "Content-Type": "text/html; charset=utf-8",
          "X-Content-Type-Options": "nosniff",
        });
        headers.set("Cache-Control", "private, no-store");
        headers.set("Content-Security-Policy", publicCsp);
        headers.set("Referrer-Policy", "no-referrer");
        return new Response(page.body, { headers, status: page.status });
      }
    }
    if (
      origin === "https://mcp.isok.dev" &&
      !entry &&
      !/^\/(mcp|api|auth)(\/|$)/.test(path) &&
      env.ASSETS
    ) {
      const asset = await env.ASSETS.fetch(r);
      if (asset.status !== 404) return asset;
      const response = new Response(asset.body, asset);
      for (const [name, value] of Object.entries({
        ...pageHeaders,
        "Content-Security-Policy": publicCsp,
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "Cache-Control": "public, no-transform, max-age=0, must-revalidate",
      }))
        response.headers.set(name, value);
      return response;
    }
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
