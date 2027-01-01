import { createFilesPort } from "../policy/files";
import type { StagedImage } from "../../shared/files-port";
import { traceId } from "../observability/ids";
import { traced } from "../observability/telemetry";
import type { Call } from "../codemode/errors";
import { executePlatformTool } from "../observability/tools";
import { clientText, recorder } from "../logs";
import { runtimeCatalog, invokeExternal, type RuntimeEntry } from "./runtime";
import { catalog } from "../../catalog";
import { boundedBody, TooLarge } from "../../shared/crypto";

import { directTools, modern, negotiate, protocol } from "./protocol";
import { maxDurationMs } from "../../shared/platform-tools";
import { runArgs } from "../../shared/tools";
import { MetaError } from "../codemode/errors";
import { hub, run, search, success } from "../codemode";

import { bearer } from "../oauth/tokens";
import { origin as issuer } from "../account/identity";
import { scope } from "./scope";

import type { Env } from "../env";
import { rootMessage } from "../../shared/failure";
import { invoke, error, writeTool, unavailable } from "./invoke";
export async function rpc(
  r: Request,
  env: Env,
  ctx: ExecutionContext,
  e: RuntimeEntry | typeof hub,
) {
  const origin = r.headers.get("Origin");
  const trace = traceId(),
    log = recorder(
      env,
      ctx,
      new URL(r.url).pathname,
      trace,
      typeof r.cf?.colo === "string" ? r.cf.colo : undefined,
    );
  let write: string | undefined;
  let root: ReturnType<typeof log.begin> | undefined,
    bytes = 0;
  const cors = new Headers({ "X-Trace-Id": trace, Vary: "Origin" });
  if (origin !== null) {
    const local = /^http:\/\/(localhost|127\.0\.0\.1)(?::(\d{1,5}))?$/.exec(
      origin,
    );
    if (
      origin !== "https://mcp.isok.dev" &&
      (!local || Number(local[2]) > 65535)
    )
      return new Response(null, { status: 403, headers: cors });
    cors.set("Access-Control-Allow-Origin", origin);
    cors.set(
      "Access-Control-Expose-Headers",
      "Allow, Retry-After, MCP-Session-Id, X-Trace-Id, X-Call-Id, WWW-Authenticate",
    );
  }
  if (r.method === "OPTIONS") {
    cors.set("Access-Control-Allow-Methods", "POST, GET, DELETE");
    cors.set(
      "Access-Control-Allow-Headers",
      "Accept, Content-Type, Authorization, MCP-Protocol-Version, Mcp-Method, Mcp-Name, MCP-Session-Id, Last-Event-ID",
    );
    return new Response(null, { status: 204, headers: cors });
  }
  const url = new URL(r.url);
  cors.set("Cache-Control", "private, no-store");
  const finish = async (res: Response) => {
    if (root || !res.ok) res = await log.annotate(res, root, bytes);
    const headers = new Headers(cors);
    headers.set("Content-Type", "application/json");
    for (const key of [
      "Retry-After",
      "Allow",
      "X-MCP-Cache",
      "X-MCP-Outcome",
      "WWW-Authenticate",
    ])
      if (res.headers.has(key)) headers.set(key, res.headers.get(key)!);
    return new Response(res.body, { status: res.status, headers });
  };
  // Modern errors omit an unavailable id; legacy clients expect null.
  let id: string | number | null | undefined =
    r.headers.get("MCP-Protocol-Version") === modern ? undefined : null;
  try {
    const authStart = Date.now();
    const principal =
      url.origin === issuer &&
      (await bearer(
        env.DB,
        r.headers,
        url.pathname,
        e.kind === "upstream" ? e.id : null,
      ));
    if (!principal) {
      const response = error(401, "请先授权", id);
      const path = url.pathname;
      response.headers.set(
        "WWW-Authenticate",
        `Bearer resource_metadata="${issuer}/.well-known/oauth-protected-resource${path}", scope="mcp:use"`,
      );
      return finish(response);
    }
    const auth = {
      label: principal.label,
      clientId: principal.clientId,
      userAgent: clientText(r.headers.get("User-Agent"), 256),
      kind: "oauth",
      id: principal.grantId,
    };
    root = log.begin(
      e.slug,
      "request",
      undefined,
      auth,
      null,
      r.headers.get("MCP-Protocol-Version") ?? undefined,
    );
    cors.set("X-Call-Id", root.call_id);
    root.telemetry.span("oauth", authStart);
    root.telemetry.stage = "upstream_gate";
    if (e.kind === "upstream") root.telemetry.upstreamHash = e.hash;
    if (r.method !== "POST") {
      if (r.method === "GET" && url.pathname === "/mcp")
        root.telemetry.details.probe = true;
      cors.set("Allow", "POST");
      const response = new Response(null, { status: 405, headers: cors });
      root.commit(response, 0, 0);
      return response;
    }
    root.telemetry.stage = "protocol";
    const body = await root.telemetry.timed("body", () =>
      boundedBody(r, 262144),
    );
    const validate = Date.now();
    bytes = body.byteLength;
    let data;
    try {
      data = JSON.parse(new TextDecoder().decode(body));
    } catch {
      return finish(error(400, "无法解析 JSON", id, undefined, -32700));
    }
    if (typeof data?.id === "string" || Number.isInteger(data?.id))
      id = data.id;
    else if (
      data?.params?._meta?.["io.modelcontextprotocol/protocolVersion"] ===
      modern
    )
      id = undefined;
    if (
      !data ||
      Array.isArray(data) ||
      (Object.hasOwn(data, "id") && id == null) ||
      typeof data.method !== "string" ||
      data.jsonrpc !== "2.0"
    )
      return finish(error(400, "请发送单个 JSON-RPC 请求", id));
    const method = data.method;
    root.telemetry.span("validate", validate);
    const catalogStart = Date.now();
    root.telemetry.stage = "catalog";
    const access = scope(
      e.kind === "hub" &&
        !["initialize", "notifications/initialized", "ping"].includes(method)
        ? await runtimeCatalog(traced(env, root).DB)
        : e.kind === "upstream"
          ? [e]
          : catalog,
    );
    root.telemetry.span("catalog", catalogStart);
    root.telemetry.stage = "protocol";
    if (method === "initialize") {
      const info = data.params?.clientInfo;
      const name = clientText(info?.name, 128);
      const version = clientText(info?.version, 64);
      if (name || version)
        root.telemetry.details.client_info = { name, version };
    }
    const mounted = e.kind === "hub" ? [] : directTools(e, access);
    const target = mounted.find((t) => t.def.name === data.params?.name);
    const tool =
      e.kind === "hub"
        ? e.tools.find((t) => t.name === data.params?.name)?.name
        : target?.def.name;
    root.tool =
      method === "tools/call" ? (tool ?? "other") : method.slice(0, 128);
    root.service = target?.owner.slug ?? e.slug;
    root.args = data.params?.arguments;
    const version = negotiate(r.headers, data, id);
    if (version instanceof Response) return finish(version);
    root.version = version;
    if (
      e.kind === "upstream" &&
      e.status &&
      (e.status === "DISABLED" ||
        (method === "tools/call" && target?.owner.kind !== "hub"))
    )
      return finish(
        Response.json(
          {
            jsonrpc: "2.0",
            id,
            error: {
              code: -32000,
              message:
                e.status === "DISABLED"
                  ? e.status
                  : "请到 /servers/" +
                    e.slug +
                    (e.status === "AUTH_EXPIRED" ? " 重新连接" : " 重新审核"),
              data: { code: e.status, retryable: false },
            },
          },
          { status: 503 },
        ),
      );
    const wire = protocol(e, version);
    if (method !== "tools/call") {
      if (version !== modern && id == null)
        return finish(new Response(null, { status: 202 }));
      if (
        ["tools/list", "resources/list", "prompts/list"].includes(method) &&
        Object.hasOwn(data.params ?? {}, "cursor")
      )
        return finish(
          error(
            version === modern ? 400 : 200,
            "此列表不接受 cursor，请省略该字段",
            id,
            undefined,
            -32602,
          ),
        );
      const result = wire.control(method, access);
      if (!result)
        return finish(
          error(
            version === modern ? 404 : 200,
            "未找到方法",
            id,
            undefined,
            -32601,
          ),
        );
      if (id == null) return finish(error(400, "请提供请求 id", id));
      return finish(Response.json({ jsonrpc: "2.0", id, result }));
    }
    if (id == null) return finish(error(400, "请提供请求 id", id));
    if (tool === undefined)
      return finish(
        error(
          version === modern ? 400 : 200,
          "未知工具，请核对工具名",
          id,
          undefined,
          -32602,
        ),
      );
    root.telemetry.stage = "execute";
    const parent = root.call_id;
    const traceRoot = root;
    const children: Call[] = [];
    let failedCalls: Call[] | undefined;
    const project = (value: Record<string, unknown>) => {
      const receipt = traceRoot.receipt();
      if (tool !== "run_code" || e.kind !== "hub")
        return wire.call(value, receipt, target?.owner.kind === "upstream");
      const slow = new Set(
        [...children].sort((a, b) => b.duration_ms - a.duration_ms).slice(0, 3),
      );
      const sub_calls =
        failedCalls ??
        children
          .filter(
            (c) =>
              children.length <= 6 ||
              c.status !== "succeeded" ||
              c.code ||
              c.overflow_file_id ||
              slow.has(c),
          )
          .map(({ created_file_id, created_link_id, ...c }) => c);
      return wire.call(value, {
        ...receipt,
        sub_calls,
        folded: failedCalls ? 0 : children.length - sub_calls.length,
      });
    };
    const platform = async (
      call: typeof traceRoot,
      name: string,
      args: unknown,
    ) => {
      const t = call.telemetry;
      t.write = name === "report_andon";
      const data = await executePlatformTool(
        traced(env, call).DB,
        {
          scopeEndpoint: e.kind === "hub" ? null : url.pathname,
          endpoint: url.pathname,
          credential_id: auth.id,
          auth_label: call.label,
          build_version: env.CF_VERSION?.id ?? null,
          mcp_version: version,
        },
        name,
        args,
        t.issued,
      ).catch((err) => {
        if (err instanceof MetaError) t.noWrite = true;
        throw err;
      });
      t.executed = true;
      return success(data);
    };
    const trusted = {
      env,
      ctx,
      signal: r.signal,
      headers: new Headers({
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": "2025-11-25",
      }),
      id,
    };
    if (e.kind === "hub" || target?.owner.kind === "hub") {
      const { arguments: args = {} } = data.params ?? {};
      const began = Date.now();
      let result;
      let bypass = false;
      try {
        if (tool === "inspect_calls" || tool === "report_andon")
          result = await platform(root, tool, args);
        else if (tool === "search_tools")
          result = success(
            search(args, access, undefined, root.telemetry, {
              ...root.receipt(),
              duration_ms: maxDurationMs,
            }),
          );
        else if (tool === "run_code") {
          const parsed = runArgs.safeParse(args);
          if (!parsed.success)
            throw new MetaError(
              "run_code 参数无效，请仅提供非空字符串 code",
              undefined,
              "INVALID_ARGUMENTS",
            );
          const trace = root;
          const running: Promise<Response>[] = [];
          try {
            result = await run(
              parsed.data.code,
              (entry, name, input, signal, raw, childId) => {
                if (entry.kind !== "upstream") write ??= writeTool(entry, name);
                const sub = log.begin(
                  entry.slug,
                  name,
                  input,
                  auth,
                  parent,
                  version,
                  childId,
                );
                sub.telemetry.stage = "execute";
                const childEnv = traced(env, sub);
                const child = (
                  entry.kind === "upstream"
                    ? invokeExternal(
                        childEnv,
                        entry,
                        name,
                        input,
                        signal,
                        sub.call_id,
                      )
                    : invoke(
                        {
                          ...trusted,
                          raw: raw ?? false,
                          id: sub.call_id,
                          env: childEnv,
                          signal,
                        },
                        { e: entry, tool: name, args: input },
                      )
                ).then((res) => {
                  if (res.headers.get("X-MCP-Cache") === "bypass")
                    bypass = true;
                  return log.annotate(
                    res,
                    sub,
                    new TextEncoder().encode(JSON.stringify(input)).length,
                  );
                });
                child.catch(() =>
                  sub.commit(
                    new Response(null, { status: 502 }),
                    0,
                    0,
                    "TOOL_UNAVAILABLE",
                  ),
                );
                running.push(child);
                return child;
              },
              access,
              r.signal,
              async (id, signal) => {
                const staged: StagedImage[] = [];
                await trace.telemetry.timed("image.reload", () =>
                  createFilesPort(
                    traced(env, trace),
                    "files",
                    staged,
                    signal,
                  ).attachPreview(id),
                );
                return staged[0];
              },
              access.allowed.has("files.get_file")
                ? async ({ bytes, ...input }, signal) => {
                    const saved = await trace.telemetry.timed(
                      "overflow.spill",
                      () =>
                        createFilesPort(
                          traced(env, trace),
                          "files",
                          [],
                          signal,
                        ).save({ ...input, body: bytes }),
                    );
                    trace.telemetry.overflow.push(saved.file_id);
                    return saved;
                  }
                : undefined,
              trace.telemetry,
              {
                trace_id: trace.trace_id,
                calls: children,
                platform(name, input, childId) {
                  const sub = log.begin(
                    "hub",
                    name,
                    input,
                    auth,
                    parent,
                    version,
                    childId,
                  );
                  const child = log
                    .flush(
                      children.flatMap((c) =>
                        c.status !== "unconfirmed" ? [c.call_id] : [],
                      ),
                    )
                    .then(() => platform(sub, name, input))
                    .then((result) =>
                      log.annotate(
                        Response.json({ jsonrpc: "2.0", id: childId, result }),
                        sub,
                        new TextEncoder().encode(JSON.stringify(input)).length,
                      ),
                    )
                    .catch((err) => {
                      sub.commit(
                        new Response(null, {
                          status: err instanceof MetaError ? 400 : 503,
                        }),
                        0,
                        0,
                        err instanceof MetaError
                          ? err.code
                          : "TOOL_UNAVAILABLE",
                      );
                      throw err;
                    });
                  running.push(child);
                  return child;
                },
              },
            );
          } finally {
            await Promise.allSettled(running);
          }
        } else throw new MetaError("未知工具，请核对工具名");
      } catch (err) {
        if (err instanceof MetaError) failedCalls = err.receipt?.calls;
        const child =
          err instanceof MetaError
            ? failedCalls?.find((c) => c.call_id === err.call_id)
            : undefined;
        if (child?.code) {
          if (child.code === "RESULT_TOO_LARGE")
            root.telemetry.deliveryFailed = true;
          root.telemetry.stage =
            child.code === "INVALID_ARGUMENTS"
              ? "child_validation"
              : child.code === "RESULT_TOO_LARGE"
                ? "delivery"
                : "child";
          root.telemetry.details.failed_child = {
            tool: child.tool,
            code: child.code,
          };
        }
        const message =
          err instanceof MetaError
            ? err.message
            : "脚本执行失败，请核对调用记录与返回值";
        const retryable =
          err instanceof MetaError &&
          err.replaySafe &&
          ["TIMEOUT", "BUSY", "RATE_LIMITED", "MAINTENANCE"].includes(err.code);
        result = {
          isError: true,
          content: [
            {
              type: "text",
              text: JSON.stringify({
                code: err instanceof MetaError ? err.code : "TOOL_UNAVAILABLE",
                message: rootMessage(
                  message,
                  retryable,
                  err instanceof MetaError
                    ? err.retry_after_seconds
                    : undefined,
                ),
                retryable,
                retry_after_seconds:
                  err instanceof MetaError && retryable
                    ? err.retry_after_seconds
                    : undefined,
                receipt:
                  err instanceof MetaError && err.receipt
                    ? { ...err.receipt, calls: undefined }
                    : undefined,
                overflow: err instanceof MetaError ? err.overflow : undefined,
              }),
            },
          ],
        };
      }
      root.telemetry.span(tool, began);
      return await finish(
        Response.json(
          { jsonrpc: "2.0", id, result: project(result) },
          {
            headers: {
              ...(bypass ? { "X-MCP-Cache": "bypass" } : {}),
              "X-MCP-Outcome":
                "isError" in result && result.isError ? "tool_error" : "ok",
            },
          },
        ),
      );
    }
    if (!target)
      return finish(
        error(200, "未知工具，请核对工具名", id, undefined, -32602),
      );
    if (target.owner.kind === "upstream")
      return finish(
        await invokeExternal(
          traced(env, root),
          target.owner,
          tool,
          data.params?.arguments === undefined ? {} : data.params.arguments,
          r.signal,
          id,
          project,
        ),
      );
    write = writeTool(target.owner, tool);
    return await finish(
      await invoke(
        {
          ...trusted,
          env: traced(env, root),
          direct: project,
          mounted: new Set(mounted.map((t) => t.def.id)),
        },
        { e: target.owner, tool, args: data.params?.arguments },
      ),
    );
  } catch (err) {
    return finish(
      err instanceof TooLarge
        ? error(413, "请求体超过 256 KiB", id)
        : unavailable(id, write),
    );
  }
}
