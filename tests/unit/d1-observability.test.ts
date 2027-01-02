import { executePlatformTool } from "../../gateway/observability/tools";
import { readFileSync } from "node:fs";
vi.mock("../../gateway/codemode/wasm", () => ({
  default: Reflect.construct(WebAssembly.Module, [
    readFileSync(
      "node_modules/@jitl/quickjs-wasmfile-release-sync/dist/emscripten-module.wasm",
    ),
  ]),
}));
import { it, expect, vi } from "vitest";
import { fixture, auth, oauth } from "./db";
import { sha256Hex } from "../../shared/crypto";
import { randomBytes } from "node:crypto";
import gateway, { type Env } from "../../gateway/router";
import { recorder, prune } from "../../gateway/logs";
import { rotate, limits } from "../../gateway/observability/quota";
import {
  createReport,
  readReport,
  listReports,
  updateReport,
  listCalls,
  readSegment,
} from "../../gateway/observability/store";
import { pack, unpack } from "../../gateway/observability/gzip";
import { traceId } from "../../gateway/observability/ids";
import { flags } from "../../gateway/observability/telemetry";
import { libraryStore, chapterBodyKey } from "../../gateway/policy/library";
import { prepareUpload, issue } from "../../gateway/policy/files";
import { r2, recordBytes } from "../../gateway/observability/resources";
const owner = {
  scopeEndpoint: null,
  endpoint: "/mcp",
  auth_label: "test",
  credential_id: "grant",
  build_version: "v1",
  mcp_version: "2025-11-25",
};
const report = {
  title: "写入后超限",
  outcome: "worked_around" as const,
  summary: "已改用分段读取",
};
const principal = { id: "grant", label: "test", kind: "oauth" };
function setup() {
  const { db, DB } = fixture(),
    waits: Promise<unknown>[] = [];
  const ctx = {
    waitUntil: (p: Promise<unknown>) => waits.push(p),
  } as unknown as ExecutionContext;
  const env = {
    DB,
    CF_VERSION: { id: "v1" },
    R2_ACCOUNT_ID: "a".repeat(32),
    R2_ACCESS_KEY_ID: "fixture",
    R2_SECRET_ACCESS_KEY: "fixture",
  } as Env;
  const log = () => recorder(env, ctx, "/mcp", traceId(), "HKG");
  const quota = () => db.prepare("SELECT * FROM obs_quota").get();
  return {
    db,
    DB,
    ctx,
    env,
    log,
    quota,
    flush: () => Promise.all(waits.splice(0)),
  };
}
it.each([
  ["  mcp_Desk/1   (Mac)\u0001  ", "mcp_Desk/1 (Mac)"],
  ["机".repeat(65), "机".repeat(64)],
  [" \t\u0001 ", "—"],
])("stores a readable OAuth client label", async (label, expected) => {
  const { log, flush, db } = setup();
  const call = log().begin("hub", "ping", undefined, { ...principal, label });
  call.commit(new Response(), 0, 0);
  await flush();
  expect(db.prepare("SELECT auth_label FROM call_logs").get()).toEqual({
    auth_label: expected,
  });
});
it("logs authenticated failures, control, discovery and swallowed failures only after OAuth", async () => {
  const { env, ctx, DB, flush } = setup();
  async function request(body: string, headers: Record<string, string>) {
    const res = await gateway.fetch(
      new Request("https://mcp.isok.dev/mcp", {
        method: "POST",
        headers,
        body,
      }),
      env,
      ctx,
    );
    await flush();
    return res.status;
  }
  expect(await request("bad", {})).toBe(401);
  expect(await request("bad", { Origin: "https://invalid.test" })).toBe(403);
  expect(await listCalls(DB, owner)).toEqual([]);
  expect(await request("bad", auth)).toBe(400);
  await request(
    JSON.stringify({ id: 1, jsonrpc: "2.0", method: "tools/list" }),
    auth,
  );
  await request(
    JSON.stringify({
      id: 2,
      jsonrpc: "2.0",
      method: "tools/call",
      params: { name: "search_tools", arguments: { limit: 1 } },
    }),
    auth,
  );
  const calls = await listCalls(DB, owner);
  expect(calls.map((c) => c.tool)).toEqual([
    "search_tools",
    "tools/list",
    "request",
  ]);
  const inspect = (args: object) =>
    executePlatformTool(DB, owner, "inspect_calls", args, new Set());
  const call_id = String(calls[0]!.id);
  expect(await inspect({ limit: 1 })).toMatchObject({
    next_before: calls[0]!.seq,
    calls: [{ call_id }],
  });
  expect(await inspect({ before: calls[0]!.seq })).toMatchObject({
    next_before: null,
    calls: [{ call_id: calls[1]!.id }, { call_id: calls[2]!.id }],
  });
  for (const args of [{ before: 1 }, { trace_id: calls[0]!.trace_id }])
    await expect(inspect({ call_id, ...args })).rejects.toMatchObject({
      code: "INVALID_ARGUMENTS",
    });
  expect(await inspect({ call_id, section: "args", limit: 1 })).toMatchObject({
    segment: { excerpt: false, next_offset: 1, total: expect.any(Number) },
  });
  const discovery = await readSegment(DB, owner, {
    call_id: String(calls[0]!.id),
    field: "discovery",
    limit: 32768,
  });
  expect(JSON.parse(discovery!.text)).toMatchObject({
    returned: 1,
    truncated: true,
    candidates: expect.arrayContaining([
      expect.objectContaining({ rank: expect.any(Number) }),
    ]),
  });
  await request(
    JSON.stringify({
      id: 3,
      jsonrpc: "2.0",
      method: "tools/call",
      params: {
        name: "run_code",
        arguments: {
          code: "try{await hub.files.put_file({})}catch(e){return 1}",
        },
      },
    }),
    auth,
  );
  expect(
    Number((await listCalls(DB, owner))[0]!.flags) & flags.swallowed,
  ).toBeTruthy();
});
it("redacts only credentials issued during this request, including copies in child and parent", async () => {
  const { env, log, db, DB, flush } = setup(),
    r = log(),
    root = r.begin("hub", "run_code", { code: "return 1" }, principal),
    sub = r.begin("files", "create_upload", {}, principal, root.call_id);
  const traced = { ...env, trace: sub };
  const upload = await prepareUpload(traced, {
    name: "a.txt",
    size_bytes: 1,
    mime_type: "text/plain",
  });
  db.prepare("UPDATE files SET state='ready',size_bytes=1 WHERE id=?").run(
    upload.file_id,
  );
  const link = await issue(traced, upload.file_id, 60);
  const business = "https://example.test/data?token=user-value";
  const result = { upload, link, business };
  for (const c of [sub, root])
    c.commit(new Response(), 1, 1, undefined, false, result);
  await flush();
  expect(upload.upload.url).toContain("X-Amz-");
  expect(link.url).toContain("/d/");
  for (const c of [root, sub]) {
    const data = await readSegment(DB, owner, {
      call_id: c.call_id,
      field: "result",
    });
    expect(data!.text).toContain(business);
    expect(data!.text).not.toContain(upload.upload.url);
    expect(data!.text).not.toContain(link.url.split("/d/")[1]);
    expect(data!.text.match(/REDACTED_CREDENTIAL/g)).toHaveLength(2);
  }
  const big = await pack("大".repeat(180000));
  expect(JSON.parse(await unpack(big.blob))).toMatchObject({ bytes: 540000 });
});
it("pins whole trees once, extends overflow, separates effects and delivery, scopes evidence and detects regression", async () => {
  const { env, log, db, DB, flush, quota } = setup(),
    now = Date.now();
  db.prepare(
    "INSERT INTO files VALUES('f_1','key','file','text/plain','text','files','ready',1,1,'tag',?,?,0)",
  ).run(now, now + 60000);
  const r = log(),
    root = r.begin("hub", "run_code", { code: "return 42" }, principal),
    child = r.begin(
      "files",
      "put_file",
      { content: "甲😀乙" },
      principal,
      root.call_id,
    );
  Object.assign(child.telemetry, {
    executed: true,
    write: true,
    deliveryFailed: true,
    overflow: ["f_1"],
  });
  const tracedEnv = { ...env, trace: child };
  const writes = db.prepare("SELECT total_changes() AS n").get()?.n;
  await r2(tracedEnv,"class_a",Promise.resolve(true));
  recordBytes(tracedEnv,31);
  await r2(tracedEnv, "class_b", Promise.resolve({size:31}));
  await r2(tracedEnv, "class_b", Promise.resolve({size:31,body:new ReadableStream(),range:{length:5}}));
  expect(db.prepare("SELECT total_changes() AS n").get()?.n).toBe(writes);
  child.commit(new Response(), 1, 2, undefined, false, { large: "data" });
  root.commit(new Response(), 1, 2);
  const other = log().begin("files", "get_file", {}, principal);
  other.commit(new Response(), 1, 1);
  await flush();
  const row = (await listCalls(DB, owner, { id: child.call_id }))[0]!;
  expect(row).toMatchObject({
    worker_colo: "HKG",
    execution_status: "ok",
    delivery_status: "failed",
    write_effect: "applied",
    has_payload: 1,
  });
  db.prepare("INSERT INTO usage_events(id,trace_id,call_id,provider,model_or_op,units,unit_type,status,meta_json,created_at) VALUES('legacy',?,?,'r2','delete',2,'ops','ok','{}',0)").run(child.trace_id,child.call_id);
  const input = {
    ...report,
    call_ids: [child.call_id],
    workaround_call_ids: [other.call_id],
    trace_ids: [root.trace_id],
  };
  const isolated = { ...owner, endpoint: "/mcp/ai", scopeEndpoint: "/mcp/ai" };
  await expect(createReport(DB, isolated, input, now)).rejects.toThrow();
  const first = await createReport(DB, owner, input, now),
    id = String(first.id);
  expect(id).toMatch(/^a_\d{6}_\w{4}$/);
  expect(await createReport(DB, owner, input, now + 299999)).toMatchObject({
    id,
    occurrence_count: 2,
  });
  expect(quota()).toMatchObject({ evidence_rows: 3, report_rows: 1 });
  expect(db.prepare("SELECT expires_at FROM files").get()?.expires_at).toBe(
    now + 60000 + 14 * 86400000,
  );
  expect(await readReport(DB, isolated, id)).toBeNull();
  expect(await listCalls(DB, isolated)).toEqual([]);
  expect(
    await listReports(DB, owner, String(row.error_fingerprint)),
  ).toHaveLength(1);
  await updateReport(
    DB,
    id,
    { status: "resolved", fix_commit: "fix" },
    "v1",
    Date.now() - 1,
  );
  env.CF_VERSION!.id = "v2";
  const retry = log().begin("files", "put_file", {}, principal);
  retry.telemetry.deliveryFailed = true;
  retry.commit(new Response(), 1, 1);
  await flush();
  expect((await listCalls(DB, owner, { id: retry.call_id }))[0]).toMatchObject({
    regression_of: id,
    flags: flags.retry,
  });
  expect((await readReport(DB, owner, id))?.regressions).toEqual([
    retry.call_id,
  ]);
  db.exec("DELETE FROM call_logs");
  expect(quota()).toMatchObject({
    log_rows: 0,
    payload_rows: 0,
    payload_bytes: 0,
    evidence_rows: 3,
  });
  const frozen = await readReport(DB, owner, id);
  expect(frozen?.failure).toHaveLength(2);
  const evidence = frozen?.evidence.find(e=>e.call.id===child.call_id);
  expect(evidence?.events).toMatchObject([{id:"legacy",units:2}]);
  expect(JSON.parse(String(evidence?.call.meta_json)).resources).toMatchObject({r2_ops:3,class_b:2,read_bytes:5,write_bytes:31});
  expect(frozen?.only_workaround[0]?.tool).toBe("get_file");
  const q = { andon_id: id, call_id: child.call_id, field: "args" as const };
  expect(await readSegment(DB, isolated, q)).toBeNull();
  expect((await readSegment(DB, owner, q))?.text).toContain("甲😀乙");
  expect(await updateReport(DB, id, { status: "open" }, "v2")).toMatchObject({
    resolved_at: null,
  });
  db.exec("DELETE FROM andon_reports");
  expect(quota()).toMatchObject({
    evidence_rows: 0,
    evidence_bytes: 0,
    report_rows: 0,
  });
});
async function ownerApi({ db, env, ctx }: ReturnType<typeof setup>) {
  const sid = randomBytes(32).toString("hex"),
    origin = "https://mcp.isok.dev";
  db.prepare("INSERT INTO web_sessions VALUES(?,'tester',?)").run(
    await sha256Hex(sid),
    Date.now() + 60000,
  );
  const headers = {
    Cookie: "__Host-hub=" + sid,
    Origin: origin,
    "X-CSRF-Token": await sha256Hex("csrf:" + sid),
  };
  return async (path: string, status = 200, patch?: object, extra = {}) => {
    const response = await gateway.fetch(
      new Request(origin + "/api/me/" + path, {
        headers: { ...headers, ...extra },
        ...(patch && { method: "PATCH", body: JSON.stringify(patch) }),
      }),
      env,
      ctx,
    );
    expect(response.status, path).toBe(status);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    const raw = await response.text();
    expect(raw).not.toMatch(/credential_id|dedupe_key|private-marker|\/d\//);
    return raw ? JSON.parse(raw) : null;
  };
}
it("pages owner failures including delivery, reads one trace and keeps frozen sections after rotation", async () => {
  const fixture = setup(),
    { DB, db, log, flush } = fixture;
  const api = await ownerApi(fixture);
  const r = log(),
    root = r.begin("hub", "run_code", { code: "return 42" }, principal),
    child = r.begin(
      "files",
      "put_file",
      { content: "甲😀乙" },
      principal,
      root.call_id,
    );
  Object.assign(child.telemetry, {
    executed: true,
    write: true,
    deliveryFailed: true,
    overflow: ["f_1"],
  });
  child.telemetry.details.extra = {
    credential_id: "private-marker",
    dedupe_key: "private-marker",
  };
  child.commit(new Response(), 1, 2, undefined, false, "abcdefgh");
  root.commit(new Response(), 2, 3, undefined, false, {
    logs: ["private-marker"],
    value: 42,
  });
  await flush();
  const failed = log().begin("files", "put_file", {}, principal);
  failed.telemetry.write = true;
  failed.commit(new Response(), 1, 1, "TIMEOUT", true, undefined, {
    message: "private-marker",
  });
  const plain = log().begin(
    "ai",
    "echo",
    { message: "private-marker" },
    principal,
  );
  plain.commit(new Response(), 1, 1, undefined, false, {
    message: "private-marker",
  });
  const bare = log().begin("hub", "inspect_calls", {}, principal);
  bare.commit(new Response(), 1, 1);
  await flush();
  const first = await api("logs?status=failed&service=files&limit=1");
  expect(first).toMatchObject({
    calls: [
      {
        call_id: failed.call_id,
        status: "timeout",
        write_effect: "unknown",
        error_code: "TIMEOUT",
      },
    ],
    next_before: first.calls[0].seq,
  });
  const next = await api(
    "logs?status=failed&limit=1&before=" + first.next_before,
  );
  expect(next).toMatchObject({
    next_before: null,
    calls: [
      {
        call_id: child.call_id,
        parent_id: root.call_id,
        trace_id: root.trace_id,
        entry_mode: "sandbox",
        client_label: "test",
        auth_kind: "oauth",
        endpoint: "/mcp",
        seq: expect.any(Number),
        error_message: null,
        error_code: null,
        error_fingerprint: expect.any(String),
        CF_VERSION: "v1",
        worker_colo: "HKG",
        isolate_cold_start: false,
        approved_hash: null,
        d1_rows_read: 0,
        d1_rows_written: 0,
        http_status: 200,
        cache_status: "bypass",
        req_bytes: 1,
        res_bytes: 2,
        upstream_status: null,
        upstream_code: null,
        overflow_state: "saved",
        mcp_version: null,
        service: "files",
        tool: "put_file",
        status: "ok",
        execution_status: "ok",
        delivery_status: "failed",
        write_effect: "applied",
        flags: [],
        failure_stage: "delivery",
        has_payload: true,
        overflow_file_ids: ["f_1"],
        regression_of: null,
        created_at: expect.any(Number),
        duration_ms: expect.any(Number),
      },
    ],
  });
  expect(
    (await api("logs?trace_id=" + root.trace_id + "&service=files")).calls,
  ).toEqual(next.calls);
  expect((await api("logs?service=fil")).calls).toEqual([]);
  const spy = vi.spyOn(DB, "prepare");
  expect((await api("logs/" + plain.call_id)).call).toMatchObject({
    sections: ["args", "result"],
    spans: [expect.objectContaining({ stage: "request" })],
  });
  const cost = spy.mock.calls.length;
  spy.mockClear();
  const detail = (await api("logs/" + root.call_id)).call;
  expect(spy.mock.calls.length).toBe(cost);
  spy.mockRestore();
  expect(detail.sections).toEqual(["args", "code", "result", "logs"]);
  expect(detail.trace_calls).toHaveLength(2);
  expect(detail.trace_calls).toContainEqual({
    call_id: child.call_id,
    parent_id: root.call_id,
    service: "files",
    tool: "put_file",
    status: "ok",
    duration_ms: next.calls[0].duration_ms,
    error_code: null,
    created_at: next.calls[0].created_at,
    has_payload: true,
  });
  expect((await api("logs/" + failed.call_id)).call.sections).toEqual([
    "args",
    "error_detail",
  ]);
  expect((await api("logs/" + bare.call_id)).call).toMatchObject({
    sections: [],
    spans: [],
    has_payload: false,
  });
  await api("logs/" + bare.call_id + "?section=args", 404);
  db.prepare("UPDATE call_logs SET trace_id='' WHERE id=?").run(bare.call_id);
  expect((await api("logs/" + bare.call_id)).call.trace_calls).toEqual([]);
  const search = log().begin("hub", "search_tools", {}, principal);
  search.telemetry.discovery = { returned: 0 };
  search.commit(new Response(), 1, 1);
  await flush();
  db.prepare(
    "UPDATE call_payloads SET sizes_json=json_set(sizes_json,'$.extra',1) WHERE call_id=?",
  ).run(search.call_id);
  expect((await api("logs/" + search.call_id)).call.sections).toEqual([
    "args",
    "discovery",
  ]);
  expect(
    (await api("logs/" + child.call_id + "?section=result&limit=4")).segment,
  ).toMatchObject({ excerpt: true, next_offset: 4 });
  const input = {
    ...report,
    tags: ["demo"],
    user_intent: "保存",
    expected: "收到回执",
    workaround: "分段读取",
    suggested_fix: "缩短回执",
    client_context: "fixture",
    call_ids: [child.call_id],
    workaround_call_ids: [plain.call_id],
  };
  const { id } = await createReport(DB, owner, input);
  const path = "andon/" + id;
  const patch = {
    status: "resolved",
    resolution_note: "已验证",
    fix_commit: "fixture",
  };
  expect(await api(path, 200, patch)).toMatchObject({
    id,
    ...patch,
    resolved_version: "v1",
  });
  db.exec("DELETE FROM call_logs");
  await api("logs/" + child.call_id, 404);
  const { andon } = await api(path);
  expect(andon).toMatchObject({
    ...input,
    workaround: [plain.call_id],
    workaround_text: input.workaround,
    ...patch,
    resolved_version: "v1",
    duplicate_of: null,
    overflow_file_ids: ["f_1"],
    trace_ids: expect.arrayContaining([root.trace_id, plain.trace_id]),
  });
  expect(andon.evidence).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        call: expect.objectContaining({ call_id: child.call_id }),
        sections: ["args", "result"],
      }),
      expect.objectContaining({ sections: detail.sections }),
    ]),
  );
  const read = path + "?call_id=" + child.call_id + "&section=args&limit=14";
  const page = (await api(read)).segment;
  expect(page).toMatchObject({ excerpt: false, next_offset: 14 });
  const end = (await api(read + "&offset=" + page.next_offset)).segment;
  expect(end.next_offset).toBeNull();
  expect(JSON.parse(page.text + end.text)).toEqual({ content: "甲😀乙" });
});
it("validates owner queries and paginates only matching andon states", async () => {
  const fixture = setup(),
    api = await ownerApi(fixture);
  for (const path of [
    "logs?status=ok",
    "logs?status=active",
    "logs?service=",
    "logs?unknown=1",
    "logs?resource=calls",
    "logs?before=0",
    "andon?status=failed",
    "andon?status=no",
    "andon?extra=x",
    "andon?offset=-1",
    "logs/x?section=unknown",
  ])
    expect(await api(path, 400)).toEqual({ code: "INVALID_ARGUMENTS" });
  await api("logs", 401, undefined, auth);
  const states = [
    "open",
    "investigating",
    "resolved",
    "closed",
    "duplicate",
  ] as const;
  for (const status of states) {
    const { id } = await createReport(fixture.DB, owner, {
      ...report,
      title: status,
      service: "ai",
      tool: "echo",
    });
    await updateReport(fixture.DB, String(id), { status }, "v1");
    expect((await api("andon?status=" + status)).reports).toMatchObject([
      {
        andon_id: id,
        title: status,
        status,
        summary: report.summary,
        outcome: report.outcome,
        endpoint: "/mcp",
        occurrence_count: 1,
        created_at: expect.any(Number),
        updated_at: expect.any(Number),
        resolved_at: ["open", "investigating"].includes(status)
          ? null
          : expect.any(Number),
        services: ["ai"],
        tools: ["echo"],
      },
    ]);
  }
  const all = await api("andon");
  expect(all.reports).toHaveLength(5);
  expect(await api("andon?status=all")).toEqual(all);
  const first = await api("andon?status=active&limit=1");
  expect(first).toMatchObject({ has_more: true, next_offset: 1 });
  const second = await api(
    "andon?status=active&limit=1&offset=" + first.next_offset,
  );
  expect(second).toMatchObject({ has_more: false, next_offset: null });
  expect(
    [...first.reports, ...second.reports].map((r) => r.status).sort(),
  ).toEqual(["investigating", "open"]);
});
it("links a root report to the original direct failure across builds without disclosing it to direct clients", async () => {
  const { db, DB, ctx, env, flush } = setup();
  const origin = "https://mcp.isok.dev",
    ai = "/mcp/ai",
    root = "/mcp";
  async function rpc(path: string, name: string, args: object) {
    const response = await gateway.fetch(
      new Request(origin + path, {
        method: "POST",
        headers: { ...oauth(path), "MCP-Protocol-Version": "2025-11-25" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      }),
      env,
      ctx,
    );
    await flush();
    const { result } = await response.json<any>();
    return JSON.parse(result.content[0].text);
  }
  const fail = async () => (await rpc(ai, "echo", {})).call_id as string;
  const original = await fail();
  const { andon_id } = await rpc(root, "report_andon", {
    ...report,
    call_ids: [original],
  });
  expect(andon_id).toMatch(/^a_/);
  db.prepare("DELETE FROM call_logs WHERE id=?").run(original);
  const sid = randomBytes(32).toString("hex");
  db.prepare("INSERT INTO web_sessions VALUES(?,'tester',?)").run(
    await sha256Hex(sid),
    Date.now() + 60000,
  );
  const headers = {
    Cookie: "__Host-hub=" + sid,
    Origin: origin,
    "X-CSRF-Token": await sha256Hex("csrf:" + sid),
  };
  async function api(path: string, method = "GET") {
    const response = await gateway.fetch(
      new Request(origin + "/api/me/" + path, {
        method,
        headers,
        ...(method === "PATCH"
          ? { body: JSON.stringify({ status: "resolved" }) }
          : {}),
      }),
      env,
      ctx,
    );
    expect(response.status).toBe(200);
    return response.json<any>();
  }
  const path = "andon/" + andon_id;
  const resolved = await api(path, "PATCH");
  expect(resolved.resolved_version).toBe("v1");
  const clock = vi.spyOn(Date, "now").mockReturnValue(resolved.resolved_at + 1);
  try {
    expect((await api("logs/" + (await fail()))).call.regression_of).toBeNull();
    env.CF_VERSION!.id = "v2";
    clock.mockReturnValue(resolved.resolved_at);
    expect((await api("logs/" + (await fail()))).call.regression_of).toBeNull();
    clock.mockReturnValue(resolved.resolved_at + 2);
    const other = recorder(env, ctx, "/mcp/files", traceId()).begin(
      "ai",
      "echo",
      {},
      principal,
    );
    other.telemetry.stage = "execute";
    other.commit(new Response(), 1, 1, "INVALID_ARGUMENTS", true);
    await flush();
    const unrelated = (await api("logs/" + other.call_id)).call;
    expect(unrelated.error_fingerprint).toBe(resolved.error_fingerprint);
    expect(unrelated.regression_of).toBeNull();
    const sandbox = await rpc(root, "run_code", {
      code: "try { await hub.ai.echo({}) } catch (err) { return err.call_id }",
    });
    const sibling = (await api("logs/" + sandbox.value)).call;
    expect(sibling.error_fingerprint).toBe(resolved.error_fingerprint);
    expect(sibling.regression_of).toBeNull();
    const call_id = await fail();
    expect((await api("logs/" + call_id)).call.regression_of).toBe(andon_id);
    expect(
      (await rpc(root, "inspect_calls", { call_id })).call,
    ).not.toHaveProperty("regression_of");
    expect((await api(path)).andon.regression_call_ids).toEqual([call_id]);
    expect(
      (await api("logs?error_fingerprint=" + resolved.error_fingerprint)).calls,
    ).toContainEqual(
      expect.objectContaining({ call_id, regression_of: andon_id }),
    );
    const local = await rpc(ai, "report_andon", {
      ...report,
      call_ids: [call_id],
    });
    expect(local.andon_id).toMatch(/^a_/);
    const view = await rpc(ai, "inspect_calls", { call_id });
    expect(view.call.call_id).toBe(call_id);
    expect(JSON.stringify(view)).not.toContain(andon_id);
    for (const query of [
      { error_fingerprint: resolved.error_fingerprint },
      { andon_id: local.andon_id },
      { resource: "andon" },
      { call_id, section: "discovery" },
      { offset: 0 },
    ])
      expect((await rpc(ai, "inspect_calls", query)).code).toBe(
        "INVALID_ARGUMENTS",
      );
    expect(
      (await listCalls(DB, { scopeEndpoint: ai }, { id: call_id }))[0]
        ?.regression_of,
    ).toBeNull();
  } finally {
    clock.mockRestore();
  }
});
it("evicts only closed reports at capacity and admits distinct reports without cooldown", async () => {
  const { DB, quota } = setup();
  const now = Date.now();
  const first = await createReport(DB, owner, report, now);
  const second = await createReport(DB, owner, report, now + 300000);
  expect(second.id).not.toBe(first.id);
  for (let i = 2; i < limits.reports; i++)
    await createReport(DB, owner, { ...report, title: String(i) }, now);
  await expect(
    createReport(DB, owner, { ...report, title: "full" }, now),
  ).rejects.toThrow();
  const submit = (extra: object) =>
    executePlatformTool(
      DB,
      owner,
      "report_andon",
      { ...report, title: "full", ...extra },
      new Set(),
    );
  await expect(submit({})).rejects.toThrow(/已满/);
  await expect(submit({ call_ids: ["c_0123456789ab"] })).rejects.toThrow(
    /call_ids/,
  );
  await updateReport(DB, String(second.id), { status: "closed" }, null);
  await createReport(DB, owner, { ...report, title: "next" }, now);
  expect(await readReport(DB, owner, String(second.id))).toBeNull();
  expect(await readReport(DB, owner, String(first.id))).toBeTruthy();
  expect(quota()?.report_rows).toBe(500);
});
it("rotates by sequence and compressed bytes without billing R2 operations", async () => {
  const { env, db, DB, quota } = setup();
  await libraryStore({
    ...env,
    LIBRARY: { delete: async () => {} } as unknown as R2Bucket,
  }).delete(["1", "2"].map((n) => chapterBodyKey("1", n, "a".repeat(64))));
  expect(db.prepare("SELECT * FROM usage_events").all()).toEqual([]);
  db.exec(`DELETE FROM call_logs;DELETE FROM usage_events;
 WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<20001) INSERT INTO call_logs(id,trace_id,service,tool,endpoint,auth_kind,credential_id,auth_label,status,http_status,duration_ms,req_bytes,res_bytes,created_at) SELECT i,'t','a','b','/mcp','oauth','c','c','ok',200,1,1,1,0 FROM n;
 INSERT INTO call_payloads(call_id,seq,spans_json,overflow_files_json,sizes_json,stored_bytes,created_at) SELECT id,seq,'[]','[]','{}',1,0 FROM call_logs ORDER BY seq DESC LIMIT 5001;
 WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<50001) INSERT INTO usage_events(id,trace_id,call_id,provider,model_or_op,unit_type,status,meta_json,created_at) SELECT i,'t','c','r2','delete','ops','ok','{}',i FROM n;`);
  await rotate(DB);
  expect(quota()).toMatchObject({
    log_rows: 18400,
    payload_rows: 4600,
    event_rows: 46000,
  });
  expect(
    db.prepare("SELECT id FROM call_logs ORDER BY seq LIMIT 1").get()?.id,
  ).toBe("1602");
  db.exec("UPDATE call_payloads SET stored_bytes=100000");
  expect(quota()?.payload_bytes).toBe(460000000);
  await rotate(DB);
  expect(Number(quota()?.payload_bytes)).toBeLessThanOrEqual(
    limits.bytes * 0.92,
  );
  expect(
    db
      .prepare("SELECT call_id FROM call_payloads ORDER BY seq DESC LIMIT 1")
      .get()?.call_id,
  ).toBe("20001");
  db.exec("UPDATE obs_quota SET log_rows=0");
  await prune(DB);
  expect(quota()?.log_rows).toBe(18400);
});
