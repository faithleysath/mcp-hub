import { ownerInspect, publicRow } from "../observability/tools";
import { updateReport } from "../observability/store";
import { MetaError } from "../codemode/errors";
import { authError } from "../oauth/error";
import { z } from "zod";
import type { Env } from "../env";
import { origin, deny, session, login, logout, github } from "./identity";
import { boundedBody, TooLarge } from "../../shared/crypto";
import { manage, pairing } from "../oauth/clients";
import { isAppAccountsPath } from "../apps/http";
import { appAccountRoute } from "../adapters/app-accounts";
import { upstreamRoute } from "../upstreams/api";
async function route(r: Request, env: Env, ctx?: ExecutionContext) {
  const url = new URL(r.url),
    p = url.pathname,
    method = r.method,
    db = env.DB;
  if (url.origin !== origin) return deny();
  const ip = r.headers.get("CF-Connecting-IP") || "unknown";
  if (r.headers.has("Authorization")) return deny(401);

  if (
    p.startsWith("/auth/") &&
    !(await env.AUTH_PERIMETER.limit({ key: ip })).success
  )
    return deny(429);
  if (p === "/auth/github" && method === "GET") return login(env);
  if (p === "/auth/github/callback" && method === "GET") return github(r, env);
  const upstream =
    p === "/auth/upstreams/callback" || /^\/api\/me\/upstreams(?:\/|$)/.test(p);
  const observation = /^\/api\/me\/(logs|andon)(?:\/([\w-]+))?$/.exec(p);
  const resource = /^\/api\/me\/(clients|grants)(?:\/([\w-]+))?$/.exec(p);
  if (
    !upstream &&
    !observation &&
    !resource &&
    !isAppAccountsPath(p) &&
    !["/api/me", "/api/me/pairing", "/auth/logout"].includes(p)
  )
    return deny(404);
  const user = await session(r, env);
  if (!user) return deny(401);
  if (method === "GET") {
    if (p === "/api/me")
      return Response.json({ login: user.login, csrf: user.csrf });
    if (p === "/api/me/pairing")
      return Response.json({ expires_at: await pairing(db) });
  }
  if (
    method !== "GET" &&
    (r.headers.get("Origin") !== origin ||
      r.headers.get("X-CSRF-Token") !== user.csrf)
  )
    return deny();
  if (p === "/auth/logout" && method === "POST") return logout(env, user.hash);
  async function body() {
    const bytes = await boundedBody(r, 8192);
    try {
      return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    } catch {
      return null;
    }
  }

  if (observation) {
    const [, kind, id] = observation;
    if (method === "GET") {
      const query = Object.fromEntries(url.searchParams);
      const allowed = id
        ? [
            "section",
            "offset",
            "limit",
            ...(kind === "andon" ? ["call_id"] : []),
          ]
        : kind === "andon"
          ? ["status", "offset", "limit"]
          : [
              "status",
              "service",
              "trace_id",
              "error_fingerprint",
              "before",
              "limit",
            ];
      const invalid = () =>
        Response.json({ code: "INVALID_ARGUMENTS" }, { status: 400 });
      if (Object.keys(query).some((key) => !allowed.includes(key)))
        return invalid();
      const args = {
        ...query,
        resource: kind === "andon" ? "andon" : "calls",
        ...(id ? (kind === "andon" ? { andon_id: id } : { call_id: id }) : {}),
      };
      for (const key of ["offset", "before", "limit"] as const)
        if (query[key] !== undefined)
          Object.assign(args, { [key]: Number(query[key]) });
      try {
        return Response.json(await ownerInspect(db, args));
      } catch (err) {
        if (err instanceof MetaError)
          return err.code === "NOT_FOUND" ? deny(404) : invalid();
        throw err;
      }
    }
    if (method !== "PATCH" || kind !== "andon" || !id) return deny(405);
    const patch = z
      .strictObject({
        status: z.enum([
          "open",
          "investigating",
          "resolved",
          "closed",
          "duplicate",
        ]),
        resolution_note: z.string().optional(),
        fix_commit: z.string().optional(),
        duplicate_of: z.string().min(1).optional(),
      })
      .safeParse(await body());
    if (!patch.success || patch.data.duplicate_of === id) return deny(400);
    const report = await updateReport(
      db,
      id,
      patch.data,
      env.CF_VERSION?.id ?? null,
    );
    return report ? Response.json(publicRow(report)) : deny(404);
  }
  if (upstream && ctx) return upstreamRoute(r, env, ctx, user.hash, body);
  if (isAppAccountsPath(p)) return appAccountRoute(r, env, user);
  if (method === "PUT" && p === "/api/me/pairing") {
    const input = z.strictObject({ open: z.boolean() }).safeParse(await body());
    if (!input.success) return deny(400);
    const expires_at = input.data.open ? Date.now() + 600000 : 0;
    await db
      .prepare("INSERT OR REPLACE INTO oauth_pairing VALUES(1,?)")
      .bind(expires_at)
      .run();
    return Response.json({ expires_at });
  }
  if (!resource?.[1]) return deny(405);
  return manage(db, resource[1], resource[2], method, body);
}
export async function platform(r: Request, env: Env, ctx?: ExecutionContext) {
  let res;
  try {
    res = await route(r, env, ctx);
  } catch (err) {
    res = deny(err instanceof TooLarge ? 413 : 503);
  }
  if (r.method === "GET" && res.status >= 400) {
    const path = new URL(r.url).pathname;
    if (path === "/auth/upstreams/callback") return authError(res.status, true);
    if (["/auth/github", "/auth/github/callback"].includes(path))
      return authError(res.status);
  }
  const headers = res.headers;
  headers.set("Cache-Control", "private, no-store");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("X-Content-Type-Options", "nosniff");
  return new Response(res.body, { status: res.status, headers });
}
