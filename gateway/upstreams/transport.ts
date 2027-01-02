import { boundedBody, TooLarge } from "../../shared/crypto";
import { z } from "zod";
import { sql } from "../../shared/d1";
import type { Env } from "../env";
import {
  snapshot,
  credentials,
  headers,
  blocked,
  lookup,
  type Row,
} from "./model";
import { custom, outbound, UpstreamFailure, failureReason } from "./network";
import { current, discover } from "./oauth";
import { schedule } from "./review";
import { createLeasePort } from "../policy/leases";
import { safeDiagnostic } from "../observability/redact";
class SessionExpired extends UpstreamFailure {}
const version = "2025-11-25";
const versions = z.enum([version, "2025-06-18", "2025-03-26"]);
function protocolVersion(value: unknown) {
  const parsed = versions.safeParse(value);
  if (!parsed.success) throw new UpstreamFailure("不支持上游协议版本");
  return parsed.data;
}
const init = {
  protocolVersion: version,
  capabilities: {},
  clientInfo: { name: "mcp-hub", version: "1" },
};
const envelope = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.string(),
  result: z.record(z.string(), z.unknown()),
});
const rpcError = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.string(),
  error: z.object({ code: z.int(), message: z.string() }),
  result: z.never().optional(),
});
export async function result(
  res: Response,
  id: string,
  telemetry?: import("../observability/telemetry").Telemetry,
) {
  function checked(value: unknown) {
    if (value && typeof value === "object" && "error" in value) {
      const parsed = rpcError.safeParse(value);
      if (!parsed.success || parsed.data.id !== id) throw Error();
      const code = parsed.data.error.code;
      if (telemetry) telemetry.code = String(code);
      throw new UpstreamFailure(
        "上游返回 JSON-RPC 错误" +
          (Number.isInteger(code) && code >= -32768 && code <= -32000
            ? " " + code
            : ""),
        code === -32602 ? "INVALID_ARGUMENTS" : undefined,
      );
    }
    return envelope.safeParse(value);
  }
  const type = res.headers
    .get("content-type")
    ?.split(";")[0]
    ?.trim()
    .toLowerCase();
  const limit = 2097152;
  const oversized = () =>
    new UpstreamFailure("上游响应超过 2 MiB", "RESULT_TOO_LARGE");
  if (type === "application/json" || res.status === 400) {
    let msg;
    try {
      msg = checked(
        JSON.parse(new TextDecoder().decode(await boundedBody(res, limit))),
      );
    } catch (error) {
      if (error instanceof TooLarge) throw oversized();
      if (res.status === 400 && !(error instanceof UpstreamFailure))
        throw new UpstreamFailure("HTTP 400 响应无效", "INVALID_RESPONSE");
      throw error;
    }
    if (!res.ok || !msg.success || msg.data.id !== id) throw Error();
    return msg.data.result;
  }
  if (type !== "text/event-stream" || !res.body) throw Error();
  const reader = res.body.getReader(),
    decoder = new TextDecoder();
  let text = "",
    size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (!done && (size += value.length) > limit) throw oversized();
      text += decoder.decode(value, { stream: !done });
      const events = text.split(/\r?\n\r?\n/);
      if (!done) text = events.pop()!;
      for (const event of events) {
        const data = event
          .split(/\r?\n/)
          .filter((l) => l.startsWith("data:"))
          .map((l) => l.slice(5).trimStart())
          .join("\n");
        if (!data) continue;
        const msg = checked(JSON.parse(data));
        if (msg.success && msg.data.id === id) return msg.data.result;
      }
      if (done) throw Error();
    }
  } finally {
    await reader.cancel();
  }
}
function send(
  url: string,
  h: Headers,
  method: string,
  params: unknown,
  id?: string,
  signal?: AbortSignal,
) {
  h.set("Accept", "application/json, text/event-stream");
  h.set("Content-Type", "application/json");
  return outbound(
    url,
    h,
    JSON.stringify({ jsonrpc: "2.0", method, params, id }),
    signal,
    method === "tools/call" ? 60000 : undefined,
  );
}
export async function challenge(url: string) {
  const id = crypto.randomUUID(),
    r = await send(url, new Headers(), "initialize", init, id);
  const metadata = /\bresource_metadata\s*=\s*"([^"]+)"/i.exec(
    r.headers.get("WWW-Authenticate") ?? "",
  )?.[1];
  if (r.status === 401 || r.status === 403) {
    await r.body?.cancel();
    return { metadata, auth: true as const };
  }
  if (!r.ok) throw new UpstreamFailure("初始化返回 HTTP " + r.status);
  const data = await result(r, id);
  const protocol = protocolVersion(data.protocolVersion);
  const { name, version } = z
    .object({ name: z.string(), version: z.unknown().optional() })
    .parse(data.serverInfo);
  return {
    auth: false as const,
    protocolVersion: protocol,
    session: r.headers.get("MCP-Session-Id"),
    name: safeDiagnostic(name).slice(0, 64) || undefined,
    version:
      typeof version === "string"
        ? safeDiagnostic(version).slice(0, 32) || undefined
        : undefined,
  };
}
async function firstPage(url: string, h: Headers, signal: AbortSignal) {
  const ready = await send(
    url,
    h,
    "notifications/initialized",
    {},
    undefined,
    signal,
  );
  await ready.body?.cancel();
  if (!ready.ok || signal.aborted) return;
  const id = crypto.randomUUID();
  const response = await send(url, h, "tools/list", {}, id, signal);
  if (!response.ok) {
    await response.body?.cancel();
    return;
  }
  const page = z
    .object({
      tools: z.array(z.object({ name: z.string() })),
      nextCursor: z.string().nullish(),
    })
    .parse(await result(response, id));
  return { toolCount: page.tools.length, hasMore: page.nextCursor != null };
}
export async function probe(url: string) {
  const deadline = Date.now() + 14000;
  const resp = await challenge(url);
  if (!resp.auth) {
    const { session, protocolVersion, name, version } = resp;
    const preview = { auth_kind: "none", protocolVersion, name, version };
    const remaining = Math.min(450, deadline - Date.now());
    if (remaining <= 0) return preview;
    const h = new Headers({ "MCP-Protocol-Version": protocolVersion });
    if (session) h.set("MCP-Session-Id", session);
    const signal = AbortSignal.timeout(remaining);
    const count = await Promise.race([
      firstPage(url, h, signal).catch(() => undefined),
      new Promise<undefined>((resolve) =>
        signal.addEventListener("abort", () => resolve(undefined), {
          once: true,
        }),
      ),
    ]);
    return { ...preview, ...count };
  }
  const info = await discover(url, resp.metadata).catch((error) => {
    if (resp.metadata)
      throw new UpstreamFailure(failureReason("发现 OAuth 元数据", error));
    return null;
  });
  return info
    ? {
        auth_kind: "oauth2",
        mode: info.client_id_metadata_document_supported
          ? "CIMD"
          : info.registration_endpoint
            ? "DCR"
            : "manual",
      }
    : { auth_kind: "bearer" };
}
async function connection(env: Env, original: Row, signal?: AbortSignal) {
  const row = await current(env, original);
  const secret = credentials(env, row);
  const h = custom(
    headers.parse(JSON.parse(row.public_headers_json)),
    secret.headers ?? {},
  );
  if (secret.bearer) h.set("Authorization", "Bearer " + secret.bearer);
  async function request(method: string, params: unknown) {
    const id =
      method === "notifications/initialized" ? undefined : crypto.randomUUID();
    const telemetry = env.trace?.telemetry;
    const sendRequest = () =>
      send(row.endpoint_url, h, method, params, id, signal);
    const r = await (telemetry
      ? telemetry.timed("upstream." + method, sendRequest)
      : sendRequest());
    if (telemetry) telemetry.status = r.status;
    if (r.status === 401)
      await sql`UPDATE upstreams SET auth_status='expired' WHERE id=${row.id} AND credential_epoch=${row.credential_epoch} AND row_version=${row.row_version}`
        .prepare(env.DB)
        .run();
    if (r.status === 404 && h.has("MCP-Session-Id")) {
      await sql`UPDATE upstreams SET session_id=NULL,protocol_version=NULL WHERE id=${row.id} AND session_id=${h.get("MCP-Session-Id")}`
        .prepare(env.DB)
        .run();
      await r.body?.cancel();
      throw new SessionExpired(method + " 返回 HTTP 404");
    }
    if (r.status === 400 && method === "tools/call" && id)
      return result(r, id, telemetry);
    if (!r.ok)
      throw new UpstreamFailure(
        method + " 返回 HTTP " + r.status,
        [401, 403].includes(r.status)
          ? "TOOL_NOT_ALLOWED"
          : r.status === 429
            ? "RATE_LIMITED"
            : [408, 504].includes(r.status)
              ? "TIMEOUT"
              : undefined,
      );
    if (!id) {
      await r.body?.cancel();
      return {} as Record<string, unknown>;
    }
    if (method === "initialize") {
      const sid = r.headers.get("MCP-Session-Id");
      if (sid) h.set("MCP-Session-Id", sid);
    }
    return result(r, id, telemetry);
  }
  async function initialize() {
    const data = await request("initialize", init);
    const protocol = protocolVersion(data.protocolVersion);
    h.set("MCP-Protocol-Version", protocol);
    await request("notifications/initialized", {});
    await sql`UPDATE upstreams SET protocol_version=${protocol},session_id=${h.get("MCP-Session-Id")} WHERE id=${row.id} AND credential_epoch=${row.credential_epoch}`
      .prepare(env.DB)
      .run();
    return data;
  }
  if (row.protocol_version) {
    h.set("MCP-Protocol-Version", protocolVersion(row.protocol_version));
    if (row.session_id) h.set("MCP-Session-Id", row.session_id);
  }
  return {
    request,
    initialize,
    reset() {
      h.delete("MCP-Session-Id");
      h.delete("MCP-Protocol-Version");
    },
  };
}
export async function sync(env: Env, ctx: ExecutionContext, row: Row) {
  if (row.auth_status !== "ready") throw new UpstreamFailure("请先完成授权");
  const acquire = await createLeasePort(env.DB, `upstream:${row.id}`)(
    "sync",
    60000,
  );
  if (!acquire) throw new UpstreamFailure("已有同步任务，请稍后重试");
  let stage = "读取授权";
  try {
    const c = await connection(env, row);
    stage = "初始化服务";
    c.reset();
    const { serverInfo, instructions = "" } = await c.initialize();
    stage = "获取工具清单";
    const tools: unknown[] = [];
    let payloadBytes = 0;
    let cursor: string | undefined;
    const seen = new Set<string>();
    do {
      const page = z
        .object({
          tools: z.array(z.unknown()),
          nextCursor: z.string().nullish(),
        })
        .parse(await c.request("tools/list", { cursor }));
      payloadBytes += new TextEncoder().encode(
        JSON.stringify(page.tools),
      ).length;
      for (const tool of page.tools) {
        tools.push(tool);
        if (tools.length > 200) break;
      }
      // 分页数组的括号和逗号有额外开销，留足余量再停抓，交给 preflight 拒绝超限快照。
      if (payloadBytes > 524288 + 600) break;
      cursor = page.nextCursor ?? undefined;
      if (cursor !== undefined) {
        if (seen.has(cursor) || seen.size >= 200)
          throw new UpstreamFailure("分页游标重复或页数超限");
        seen.add(cursor);
      }
    } while (cursor !== undefined && tools.length <= 200);
    stage = "保存审核快照";
    await acquire.check();
    await schedule(env, ctx, row, { serverInfo, instructions, tools });
    await sql`UPDATE upstreams SET last_synced_at=${Date.now()},last_sync_error=NULL WHERE id=${row.id} AND credential_epoch=${row.credential_epoch}`
      .prepare(env.DB)
      .run();
  } catch (error) {
    await sql`UPDATE upstreams SET last_sync_error=${failureReason(stage, error)},review_id=NULL,review_status='review_error' WHERE id=${row.id} AND credential_epoch=${row.credential_epoch}`
      .prepare(env.DB)
      .run();
  } finally {
    await acquire.release();
  }
}
export async function call(
  env: Env,
  entry: { slug: string; id: string; hash: string },
  name: string,
  args: unknown,
  signal: AbortSignal,
  onSend?: () => void,
) {
  signal = AbortSignal.any([signal, AbortSignal.timeout(60000)]);
  const row = await lookup(env.DB, entry.slug);
  if (
    !row ||
    row.id !== entry.id ||
    row.approved_hash !== entry.hash ||
    blocked(row)
  )
    throw Error();
  const c = await connection(env, row, signal);
  if (!row.protocol_version) await c.initialize();
  const epoch = row.credential_epoch;
  async function checkLive() {
    const live = await lookup(env.DB, entry.slug);
    if (
      !live ||
      live.id !== entry.id ||
      live.credential_epoch !== epoch ||
      live.approved_hash !== entry.hash ||
      blocked(live)
    )
      throw Error();
    signal.throwIfAborted();
  }
  async function invoke() {
    await checkLive();
    onSend?.();
    return c.request("tools/call", { name, arguments: args });
  }
  const data = await invoke().catch(async (error) => {
    if (!(error instanceof SessionExpired)) throw error;
    const approved = snapshot.parse(JSON.parse(row.approved_snapshot_json!));
    if (
      approved.tools.find((t) => t.name === name)?.annotations.readOnlyHint !==
      true
    )
      throw error;
    await checkLive();
    c.reset();
    await c.initialize();
    return invoke();
  });
  const parsed = toolResult.safeParse(data);
  return parsed.success
    ? parsed.data
    : {
        malformed: true as const,
        executed: data.isError === false || data.isError === undefined,
      };
}
const media = { mimeType: z.string(), data: z.string() };
const block = z.discriminatedUnion("type", [
  z.looseObject({ type: z.literal("text"), text: z.string() }),
  z.looseObject({ type: z.literal("image"), ...media }),
  z.looseObject({ type: z.literal("audio"), ...media }),
  z.looseObject({
    type: z.literal("resource_link"),
    uri: z.string(),
    name: z.string(),
    mimeType: z.string().optional(),
    size: z.number().optional(),
    description: z.string().optional(),
  }),
  z.looseObject({
    type: z.literal("resource"),
    resource: z
      .looseObject({
        uri: z.string(),
        mimeType: z.string().optional(),
        text: z.string().optional(),
        blob: z.string().optional(),
      })
      .refine((v) => v.text !== undefined || v.blob !== undefined),
  }),
]);
const toolResult = z
  .object({
    content: z.array(block).optional(),
    structuredContent: z.record(z.string(), z.unknown()).optional(),
    isError: z.boolean().optional(),
  })
  .refine((v) => v.content !== undefined || v.structuredContent !== undefined)
  .transform((v) => ({ ...v, content: v.content ?? [] }));
