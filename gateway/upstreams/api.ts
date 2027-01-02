import { directInstructions } from "../../shared/wire-catalog";
import { z } from "zod";
import { sql } from "../../shared/d1";
import type { Env } from "../env";
import { upstreamVault } from "../policy/app-accounts";
import { begin, complete } from "./oauth";
import { challenge, probe, sync } from "./transport";
import {
  headers,
  canonical,
  lookup,
  slugSchema,
  credentials,
  secrets,
  blocked,
  type Secrets,
  type Row,
} from "./model";
import { custom, endpoint, failureReason } from "./network";
import {
  expireReviews,
  schedule,
  today,
  overrideReview,
  invalidSnapshot,
  preflight,
} from "./review";
import { deny } from "../account/identity";
const fields = z.strictObject({
  name: z.string().trim().min(1).max(64),
  summary: z.string().trim().max(180),
  endpoint_url: z.string().max(2048),
  enabled: z.boolean(),
  auth_kind: z.enum(["none", "bearer", "headers", "oauth2"]),
  bearer: z.string().trim().min(1).optional(),
  public_headers: headers.optional(),
  secret_headers: headers.optional(),
  client_id: z.string().min(1).optional(),
  client_secret: z.string().min(1).optional(),
  scope: z.string().optional(),
});
function view(row: Row, detail = false) {
  const latest = row.latest_snapshot_json
    ? JSON.parse(row.latest_snapshot_json)
    : null;
  const approved =
    detail && row.approved_snapshot_json
      ? JSON.parse(row.approved_snapshot_json)
      : null;
  const check = detail && latest ? preflight(latest) : undefined;
  const invalid =
    detail && row.latest_hash !== null && (!latest || check?.rejected);
  return {
    slug: row.slug,
    name: row.name,
    summary: row.summary,
    enabled: !!row.enabled,
    auth_status: row.auth_status,
    auth_kind: row.auth_kind,
    review_status: row.review_status,
    blocked: blocked(row),
    count: latest?.tools?.length ?? 0,
    ...(!detail && Array.isArray(latest?.tools)
      ? {
          tool_search: latest.tools
            .slice(0, 200)
            .map((t: unknown) => {
              if (!t || typeof t !== "object") return "";
              return ["name", "title", "description"]
                .map((key) => {
                  const value = Object.getOwnPropertyDescriptor(t, key)?.value;
                  return typeof value === "string" ? value.slice(0, 128) : "";
                })
                .join(" ");
            })
            .join(" "),
        }
      : {}),
    auto_review_count:
      row.auto_review_day === today() ? row.auto_review_count : 0,
    last_sync_error: row.last_sync_error,
    ...(detail
      ? {
          endpoint_url: row.endpoint_url,
          latest: invalid ? null : latest,
          preflight_error: invalid
            ? invalidSnapshot +
              (check?.problem ? " 不支持的字段 " + check.problem : "")
            : null,
          approved,
          instructions: {
            approved: directInstructions(
              "upstream",
              approved?.instructions ?? "",
            ),
            latest: directInstructions(
              "upstream",
              invalid ? "" : (latest?.instructions ?? ""),
            ),
          },
          latest_hash: row.latest_hash,
          credential_epoch: row.credential_epoch,
          approved_hash: row.approved_hash,
          review_trigger: row.review_trigger,
          report: row.review_report_json
            ? JSON.parse(row.review_report_json)
            : null,
          last_synced_at: row.last_synced_at,
          reviewed_at: row.reviewed_at,
          public_headers: JSON.parse(row.public_headers_json),
        }
      : {}),
  };
}
function invalid(reason: string) {
  return Response.json({ reason }, { status: 400 });
}
async function save(env: Env, ctx: ExecutionContext, raw: unknown, old?: Row) {
  const input = old
    ? fields.partial().parse(raw)
    : fields
        .extend({
          slug: slugSchema,
          summary: fields.shape.summary.default(""),
          enabled: fields.shape.enabled.default(true),
          auth_kind: fields.shape.auth_kind.default("none"),
        })
        .parse(raw);
  const slug = old?.slug ?? z.object({ slug: slugSchema }).parse(raw).slug;
  const id = old?.id ?? crypto.randomUUID(),
    url = endpoint(input.endpoint_url ?? old!.endpoint_url).href;
  const name = input.name ?? old!.name,
    summary = input.summary ?? old?.summary ?? "",
    kind = input.auth_kind ?? old!.auth_kind,
    enabled = Number(input.enabled ?? old?.enabled ?? 1);
  const same = old && old.endpoint_url === url && old.auth_kind === kind;
  let reset =
    !same ||
    !!(
      input.secret_headers ||
      input.public_headers ||
      input.bearer ||
      input.client_id ||
      input.client_secret ||
      input.scope !== undefined
    );
  const prev = same ? credentials(env, old) : {};
  const secret: Secrets = {};
  const pub =
    kind === "headers"
      ? (input.public_headers ??
        (same ? headers.parse(JSON.parse(old.public_headers_json)) : {}))
      : {};
  if (kind === "headers") {
    const entries = Object.entries(
      input.secret_headers ?? prev.headers ?? {},
    ).map(([k, v]) => [k, v || prev.headers?.[k] || ""]);
    secret.headers = Object.fromEntries(entries);
    if (
      Object.keys(pub).some((key) =>
        /authorization|token|api[-_]?key|secret|password/i.test(key),
      )
    )
      return invalid("请将令牌、密钥等敏感请求头设为机密。");
    if (
      same &&
      canonical(pub) === canonical(JSON.parse(old.public_headers_json)) &&
      canonical(secret.headers) === canonical(prev.headers ?? {})
    )
      reset = false;
    if (
      !custom(pub, secret.headers!).keys().next().value ||
      Object.values(secret.headers!).some((v) => !v)
    )
      return invalid("请填写请求头名称和机密值。");
  } else if (kind === "bearer") {
    secret.bearer = input.bearer ?? prev.bearer;
    if (same && old.auth_status === "ready" && secret.bearer === prev.bearer)
      reset = false;
    if (!secret.bearer || /[\r\n]/.test(secret.bearer))
      return invalid("请填写有效的 Bearer 令牌。");
  } else if (kind === "oauth2") {
    Object.assign(secret, {
      client_id: input.client_id ?? prev.client_id,
      client_secret:
        input.client_secret ??
        (input.client_id ? undefined : prev.client_secret),
      scope: input.scope ?? prev.scope,
    });
  }
  const epoch = (old?.credential_epoch ?? 0) + Number(reset);
  const enc = !reset
    ? old!.credentials_enc
    : kind === "none"
      ? null
      : upstreamVault(env, id, secrets).seal(secret, epoch);
  const status = reset
    ? kind === "oauth2"
      ? "pending"
      : "ready"
    : old!.auth_status;
  const clear = reset
    ? sql`last_sync_error=NULL,session_id=NULL,protocol_version=NULL,token_expires_at=NULL,review_id=NULL,review_status='pending',review_report_json=NULL,latest_hash=NULL,latest_snapshot_json=NULL,approved_hash=NULL,approved_snapshot_json=NULL,`
    : sql``;
  const query = old
    ? sql`UPDATE upstreams SET ${clear} name=${name},summary=${summary},enabled=${enabled},endpoint_url=${url},auth_kind=${kind},auth_status=${status},public_headers_json=${JSON.stringify(pub)},credentials_enc=${enc},credential_epoch=${epoch},row_version=row_version+1 WHERE id=${id} AND row_version=${old.row_version} RETURNING *`
    : sql`INSERT INTO upstreams(id,slug,name,summary,enabled,endpoint_url,auth_kind,auth_status,public_headers_json,credentials_enc,credential_epoch,created_at) VALUES(${id},${slug},${name},${summary},${enabled},${url},${kind},${status},${JSON.stringify(pub)},${enc},${epoch},${Date.now()}) ON CONFLICT(slug) DO NOTHING RETURNING *`;
  const row = await query.prepare(env.DB).first<Row>();
  if (!row) return deny(409);
  if (reset && status === "ready") await sync(env, ctx, row);
  return show(env, slug, old ? 200 : 201);
}
async function show(env: Env, slug: string, status = 200) {
  const row = await lookup(env.DB, slug);
  if (!row) return deny(404);
  return Response.json(
    {
      ...view(row, true),
      secret_keys:
        row.auth_kind === "headers"
          ? Object.keys(credentials(env, row).headers ?? {})
          : [],
    },
    { status },
  );
}
export async function upstreamRoute(
  r: Request,
  env: Env,
  ctx: ExecutionContext,
  owner: string,
  body: () => Promise<unknown>,
) {
  const url = new URL(r.url),
    method = r.method;
  try {
    if (url.pathname === "/auth/upstreams/callback")
      return method === "GET"
        ? await complete(env, url.searchParams, owner, (row) =>
            sync(env, ctx, row),
          )
        : deny(405);
    const [, slug, action] =
      /^\/api\/me\/upstreams(?:\/([\w-]+)(?:\/(sync|review|override|oauth\/start))?)?$/.exec(
        url.pathname,
      ) ?? [];
    await expireReviews(env.DB);
    if (url.pathname === "/api/me/upstreams") {
      if (method === "POST") return await save(env, ctx, await body());
      if (method !== "GET") return deny(405);
      const rows = await env.DB.prepare(
        "SELECT * FROM upstreams ORDER BY created_at",
      ).all<Row>();
      return Response.json(rows.results.map((row) => view(row)));
    }
    if (slug === "probe" && method === "POST" && !action) {
      const input = z
        .strictObject({ endpoint_url: z.string() })
        .parse(await body());
      return Response.json(await probe(input.endpoint_url));
    }
    if (!slug || !slugSchema.safeParse(slug).success) return deny(404);
    if (!action && method === "GET") return await show(env, slug);
    const row = await lookup(env.DB, slug);
    if (!row) return deny(404);
    if (!action && method === "PATCH")
      return await save(env, ctx, await body(), row);
    if (!action && method === "DELETE") {
      await sql`DELETE FROM upstreams WHERE id=${row.id}`.prepare(env.DB).run();
      return new Response(null, { status: 204 });
    }
    if (method !== "POST") return deny(405);
    if (action === "oauth/start" && row.auth_kind === "oauth2")
      return await begin(
        env,
        row,
        owner,
        (await challenge(row.endpoint_url)).metadata,
      );
    if (action === "override") {
      const input = z
        .strictObject({
          latest_hash: z.string().regex(/^[a-f0-9]{64}$/),
          credential_epoch: z.int().nonnegative(),
          confirm: z.literal(true),
        })
        .safeParse(await body());
      if (!input.success) return invalid("请核对快照版本并确认信任。");
      const outcome = await overrideReview(
        env,
        row,
        input.data.latest_hash,
        input.data.credential_epoch,
      );
      if (outcome === "invalid")
        return Response.json({ reason: invalidSnapshot }, { status: 422 });
      if (outcome === "conflict") return deny(409);
      return await show(env, slug);
    }
    if (action === "sync") await sync(env, ctx, row);
    else if (
      action === "review" &&
      row.latest_snapshot_json &&
      !row.last_sync_error
    )
      await schedule(env, ctx, row, JSON.parse(row.latest_snapshot_json), true);
    else return invalid("当前状态无法执行此操作，请检查授权并重新同步。");
    return await show(env, slug);
  } catch (error) {
    if (url.pathname === "/auth/upstreams/callback")
      return invalid("授权未完成，请重新连接。");
    const stage = url.pathname.endsWith("/probe")
      ? "探测服务"
      : url.pathname.endsWith("/oauth/start")
        ? "发现 OAuth 配置"
        : "处理上游配置";
    return Response.json(
      { reason: failureReason(stage, error) },
      { status: 400 },
    );
  }
}
