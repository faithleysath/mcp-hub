import { createRemoteJWKSet, jwtVerify } from "jose";
import { z } from "zod";
import { governance } from "./governance";
import { runtime } from "./platform/runtime";
import { TooLarge } from "../../shared/body";
import type { Env } from "./index";
import { panel } from "./panel";
export interface AdminEnv {
  ACCESS_ISSUER: string;
  ACCESS_AUD: string;
  ACCESS_ALLOWED_EMAIL: string;
  SQL: AnalyticsSQLBinding;
}
let keys: ReturnType<typeof createRemoteJWKSet> | undefined;
let keyIssuer = "";
export async function authorized(r: Request, env: AdminEnv) {
  const jwt = r.headers.get("Cf-Access-Jwt-Assertion");
  const {
    ACCESS_ISSUER: issuer,
    ACCESS_AUD: audience,
    ACCESS_ALLOWED_EMAIL: email,
  } = env;
  if (
    !jwt ||
    !audience ||
    !email?.trim() ||
    !/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(issuer)
  )
    return false;
  try {
    if (!keys || issuer !== keyIssuer) {
      keys = createRemoteJWKSet(new URL(issuer + "/cdn-cgi/access/certs"));
      keyIssuer = issuer;
    }
    const { payload } = await jwtVerify(jwt, keys, {
      algorithms: ["RS256"],
      issuer,
      audience,
      requiredClaims: ["exp", "email", "sub"],
    });
    return (
      typeof payload.email === "string" &&
      payload.email.toLowerCase() === email.trim().toLowerCase()
    );
  } catch {
    return false;
  }
}
// blob4 保留原始分类，旧 error 数据不追溯拆分。
export function queryFor(days: number, auth = "all") {
  if (![1, 7, 30].includes(days)) throw Error("range");
  return `SELECT toStartOf${days === 1 ? "Hour" : "Day"}(timestamp) AS bucket, blob1 AS slug, blob3 AS tool, blob4 AS outcome, COUNT(*) AS calls FROM events.analyticsEngine.mcp_hub WHERE timestamp >= NOW() - INTERVAL '${days}' DAY ${auth === "key" ? "AND blob8 = 'key'" : auth === "anon" ? "AND blob8 = 'anon'" : ""} GROUP BY bucket, slug, tool, outcome`;
}
const headers = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy":
    "default-src 'none'; connect-src 'self'; style-src 'self'; script-src 'self'; img-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
};
export async function admin(r: Request, env: Env) {
  const fail = (status: number) => new Response(null, { status, headers });
  try {
    if (!(await authorized(r, env))) return fail(403);
    const url = new URL(r.url),
      path = url.pathname,
      get = r.method === "GET";
    if (get && ["/admin", "/admin/"].includes(path))
      return new Response(panel, {
        headers: { ...headers, "Content-Type": "text/html;charset=utf-8" },
      });
    if (!path.startsWith("/api/admin/")) return fail(404);
    if (
      !get &&
      (r.headers.get("Origin") !== url.origin ||
        r.headers.get("X-Admin-CSRF") !== "1" ||
        r.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !==
          "application/json")
    )
      return fail(403);
    if (
      get &&
      (path === "/api/admin/overview" || path === "/api/admin/metrics")
    ) {
      const legacy = path.endsWith("/metrics");
      const window = z
        .enum(["24h", "7d", "30d"])
        .parse(url.searchParams.get("window") ?? "24h");
      const auth = z
        .enum(["all", "key", "anon"])
        .parse(url.searchParams.get("auth") ?? "all");
      const days = legacy
        ? Number(url.searchParams.get("days") ?? 1)
        : { "24h": 1, "7d": 7, "30d": 30 }[window];
      if (![1, 7, 30].includes(days)) return fail(400);
      const rows = (
        await env.SQL.query<{ outcome: string }>({
          query: queryFor(days, auth),
        })
      ).data.map((row) => ({
        ...row,
        group: ["tool_error", "timeout"].includes(row.outcome)
          ? "error"
          : row.outcome,
      }));
      if (legacy) return Response.json(rows, { headers });
      const ledger = await env.LEDGER.get(
        env.LEDGER.idFromName("global"),
      ).fetch("https://internal/neurons");
      if (!ledger.ok) return fail(503);
      return Response.json(
        {
          rows,
          used: await ledger.json(),
          cap: (await runtime(env.DB)).aiDailyNeuronsCap,
        },
        { headers },
      );
    }
    const data = await governance(
      r,
      env.DB,
      env.ACCESS_ALLOWED_EMAIL.trim().toLowerCase(),
    );
    return data === undefined ? fail(404) : Response.json(data, { headers });
  } catch (e) {
    return fail(
      e instanceof z.ZodError || e instanceof SyntaxError
        ? 400
        : e instanceof TooLarge
          ? 413
          : 503,
    );
  }
}
