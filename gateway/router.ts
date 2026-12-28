import { vaultConfigured } from "./adapters/tomato/vault-crypto";
import { originOnline } from "./adapters/bilibili";
import { hasLibrary } from "./policy/library";
import { policy } from "../shared/policy";
import type { ServiceSlug } from "../shared/services";
import { pageHeaders, publicCsp } from "../shared/security";
import { download, missing } from "./download";
import { downloadOrigin, cleanFiles, hasBucket } from "./policy/files";
import { prune } from "./logs";
import { catalog } from "../catalog";
import { hub } from "./codemode";
import type { Env } from "./env";
import { oauth, cleanup } from "./oauth/http";
import { rpc } from "./mcp/http";
import type { TomatoRuntimeRpc } from "./adapters/tomato/rpc-types";

export type { Env } from "./env";
export default {
  async scheduled(_event: ScheduledController, env: Env) {
    await cleanup(env.DB);
    await prune(env.DB);
    await cleanFiles(env);
    try {
      const ns = env.TOMATO_RUNTIME;
      if (ns) {
        const stub = ns.get(
          ns.idFromName("tomato-runtime"),
        ) as unknown as TomatoRuntimeRpc;
        await stub.reconcileFromCron();
      }
    } catch {
      console.error("Tomato hourly maintenance failed");
    }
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
      const enabled = (slug: ServiceSlug) =>
        !!env.DB && policy.services[slug]?.enabled !== false;
      const status: Record<ServiceSlug, boolean> = {
        "netease-music": enabled("netease-music"),
        files:
          enabled("files") && policy.upstreams.r2 !== false && hasBucket(env),
        ai: enabled("ai") && policy.upstreams.workers_ai !== false && !!env.AI,
        "tomato-novel":
          enabled("tomato-novel") &&
          !!env.TOMATO_DB &&
          !!env.TOMATO_RUNTIME &&
          vaultConfigured(env) &&
          hasLibrary(env),
        bilibili:
          enabled("bilibili") &&
          !!env.BILIBILI_ORIGIN_KEY &&
          (await originOnline(env.BILIBILI_ORIGIN_KEY, ctx)),
      };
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
      return platform(r, env);
    }
    if (path === "/mcp") return rpc(r, env, ctx, hub);
    const entry = catalog.find((e) => path === "/mcp/" + e.slug);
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
