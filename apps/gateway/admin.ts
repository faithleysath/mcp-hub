import { createRemoteJWKSet, jwtVerify } from "jose";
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
export function queryFor(days: number) {
  if (![1, 7, 30].includes(days)) throw Error("range");
  return `SELECT toStartOf${days === 1 ? "Hour" : "Day"}(timestamp) AS bucket, blob1 AS slug, blob3 AS tool, blob4 AS outcome, COUNT(*) AS calls FROM events.analyticsEngine.mcp_hub WHERE timestamp >= NOW() - INTERVAL '${days}' DAY GROUP BY bucket, slug, tool, outcome`;
}
export async function admin(r: Request, env: AdminEnv) {
  const headers = {
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy":
      "default-src 'none'; connect-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
  };
  if (!(await authorized(r, env)))
    return new Response(null, { status: 403, headers });
  const url = new URL(r.url);
  if (r.method === "GET" && ["/admin", "/admin/"].includes(url.pathname))
    return new Response(panel, {
      headers: { ...headers, "Content-Type": "text/html; charset=utf-8" },
    });
  if (r.method !== "GET" || url.pathname !== "/api/admin/metrics")
    return new Response(null, { status: 404, headers });
  const days = Number(url.searchParams.get("days") ?? 1);
  if (![1, 7, 30].includes(days))
    return new Response(null, { status: 400, headers });
  try {
    const rows = (
      await env.SQL.query<{ outcome: string }>({ query: queryFor(days) })
    ).data;
    return Response.json(
      rows.map((row) => ({
        ...row,
        group: ["tool_error", "timeout"].includes(row.outcome)
          ? "error"
          : row.outcome,
      })),
      { headers },
    );
  } catch {
    return new Response(null, { status: 503, headers });
  }
}
