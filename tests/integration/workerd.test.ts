import { migrate, bindings } from "../migrations";
import { Ajv2020 } from "ajv/dist/2020.js";
import { hub } from "../../shared/tools";
import { protocol } from "../../gateway/mcp/protocol";
import { scope } from "../../gateway/mcp/scope";
import { platformTools } from "../../shared/platform-tools";
import { companionNames } from "../../gateway/mcp/protocol";
import { measureSearchPage, searchPageBudget } from "../../shared/search-budget";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { compatibility } from "../integration/harness";
import { it, expect, beforeAll, afterAll, describe, vi } from "vitest";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { build } from "esbuild";
import { readFileSync, writeFileSync } from "node:fs";
import { gunzipSync, inflateSync } from "node:zlib";
import { clipAac } from "../../servers/netease-music/audio/aac";
import { BufferSource, Input, MP4 } from "mediabunny";
import {
  randomBytes,
  createHash,
  createCipheriv,
  createDecipheriv,
} from "node:crypto";
const REGKEY_B64 = (() => {
  const iv = Buffer.alloc(16, 7);
  const key = Buffer.from("0123456789abcdef", "utf8");
  const master = Buffer.from("ac25c67ddd8f38c1b37a2348828e222e", "hex");
  const c = createCipheriv("aes-128-cbc", master, iv);
  return Buffer.concat([iv, c.update(key), c.final()]).toString("base64");
})();
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const origin = "https://mcp.isok.dev";
import { createAppAccountPort } from "../../gateway/policy/app-accounts";
import { accountSchemas } from "../../servers/netease-music/account/workflow";
const fixtureKey = Buffer.from(
  Uint8Array.from({ length: 32 }, (_, i) => (i * 3 + 11) & 255),
).toString("base64");
let workerSource: string;
beforeAll(async () => {
  const bundle = await build({
    entryPoints: ["gateway/worker.ts"],
    platform: "node",
    external: ["cloudflare:*"],
    plugins: [
      {
        name: "quickjs",
        setup(b) {
          b.onResolve({ filter: /decoder\.opt\.wasm$/ }, () => ({
            path: "./mp3.wasm",
            external: true,
          }));
          b.onResolve({ filter: /emscripten-module\.wasm$/ }, () => ({
            path: "./quickjs.wasm",
            external: true,
          }));
        },
      },
    ],
    format: "esm",
    bundle: true,
    write: false,
  });
  const worker = bundle.outputFiles[0];
  if (!worker) throw Error("Worker bundle missing");
  workerSource = worker.text;
});

type Outbound = (r: {
  url: string;
  headers: { has(name: string): boolean; get(name: string): string | null };
  arrayBuffer(): Promise<ArrayBuffer>;
}) => Promise<Response>;
async function fixture(music?: Outbound, external?: Outbound) {
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: [
        ...(external
          ? [
              {
                type: "ESModule" as const,
                path: "external.mjs",
                contents: `import worker from "./worker.mjs";
            export { TomatoRuntimeDO } from "./worker.mjs";
            const AI = { async run() {
              return {response:{verdict:"approve",risk_level:"low",summary:"ok",findings:[]}};
            }};
            export default {fetch(r,env,ctx){return worker.fetch(r,{...env,AI},ctx)}};`,
              },
            ]
          : []),
        {
          type: "ESModule",
          path: "worker.mjs",
          contents: workerSource,
        },
        {
          type: "CompiledWasm",
          path: "mp3.wasm",
          contents: readFileSync(
            "node_modules/minimp3-wasm/dist/decoder.opt.wasm",
          ),
        },
        {
          type: "CompiledWasm",
          path: "quickjs.wasm",
          contents: readFileSync(
            "node_modules/@jitl/quickjs-wasmfile-release-sync/dist/emscripten-module.wasm",
          ),
        },
      ],
      ...compatibility,
      outboundService: async (r) => {
        if (external && new URL(r.url).origin === "https://tools.example.com")
          return external(r);
        if (music && /\.(163\.com|127\.net)$/.test(new URL(r.url).hostname))
          return music(r);
        if (r.url === "https://source.example.com/document")
          return new Response("%PDF-fixture");
        if (r.url === "https://source.example.com/large")
          return new Response(new Uint8Array(5242881));
        if (r.url.includes("/service/2/device_register/"))
          return Response.json({
            device_id_str: "7123456789012345678",
            install_id_str: "8123456789012345678",
          });
        if (r.url.includes("/service/2/app_alert_check/"))
          return Response.json({ message: "success" });
        if (r.url.includes("/reading/user/privilege/add/v/"))
          return Response.json({ code: 0 });
        if (r.url.includes("/reading/crypt/registerkey"))
          return Response.json({
            code: 0,
            data: { key: REGKEY_B64, keyver: 1 },
          });
        if (r.url.includes("/reading/bookapi/search/tab/v")) {
          const big = new URL(r.url).searchParams.get("query") === "BIG";
          const n = big ? 50 : 3;
          const data = Array.from({ length: n }, (_, i) => ({
            book_data: {
              book_id: String(7422707296066604000n + BigInt(i)),
              book_name: "测试书" + i,
              author: "作者甲",
              abstract: big ? "长".repeat(2000) : "短简介",
            },
          }));
          return Response.json({ code: 0, search_tabs: [{ data }] });
        }
        throw Error("Unexpected origin");
      },
      d1Databases: bindings,
      r2Buckets: ["FILES", "LIBRARY"],
      durableObjects: {
        TOMATO_RUNTIME: { className: "TomatoRuntimeDO", useSQLite: true },
      },
      bindings: {
        CREDENTIAL_ENC_KEY: fixtureKey,
        R2_ACCOUNT_ID: "a".repeat(32),
        R2_ACCESS_KEY_ID: "fixture",
        R2_SECRET_ACCESS_KEY: "fixture",
      },
    }),
  );
  try {
    const db = await mf.getD1Database("DB");
    await Promise.all(
      bindings.map(async (binding) =>
        migrate(await mf.getD1Database(binding), binding),
      ),
    );
    await db.exec(
      "INSERT INTO oauth_clients VALUES('client',0,'test','[]','none',NULL,0)",
    );
    const tokens = new Map<string, string>();
    const grants = [];
    for (const path of ["/mcp", ...catalog.map((e) => "/mcp/" + e.slug)]) {
      const token = "mcp_oat_" + randomBytes(32).toString("base64url");
      tokens.set(path, token);
      grants.push(
        db
          .prepare(
            "INSERT INTO oauth_grants(id,client_id,resource,scope,redirect_uri,challenge,created_at,expires_at,last_used_at) VALUES(?,'client',?,'mcp:use','','',0,9999999999999,NULL)",
          )
          .bind(path, origin + path),
        db
          .prepare(
            "INSERT INTO oauth_tokens VALUES(?,?,'access',9999999999999,NULL)",
          )
          .bind(sha(token), path),
      );
    }
    await db.batch(grants);
    const oauth = (path: string) => ({
      Authorization: "Bearer " + tokens.get(path),
    });
    const rpc = (
      path: string,
      headers: Record<string, string> = {},
      name = "search_tools",
      args: object = {},
    ) =>
      mf.dispatchFetch(origin + path, {
        method: "POST",
        headers: {
          ...oauth(path),
          "MCP-Protocol-Version": "2025-11-25",
          ...headers,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      });

    return { mf, oauth, db, rpc };
  } catch (err) {
    await mf.dispose();
    throw err;
  }
}
it("workerd: external MCP import, review, discovery-execution, sync recovery and revocation", async () => {
  let outage = false,
    expired = 0,
    sessions = 0,
    calls = 0;
  const { mf, db, rpc } = await fixture(undefined, async (r) => {
    const secure = new URL(r.url).pathname === "/remote";
    if (r.headers.get("Authorization") !== (secure ? "Bearer fixture" : null))
      return new Response(null, { status: 401 });
    if (outage) return new Response(null, { status: 502 });
    const { method, id, params } = JSON.parse(
      new TextDecoder().decode(await r.arrayBuffer()),
    );
    if (method === "notifications/initialized")
      return new Response(null, { status: 202 });
    const reply = (result: object) =>
      Response.json({ jsonrpc: "2.0", id, result });
    if (method === "initialize") {
      expect(r.headers.has("MCP-Session-Id")).toBe(false);
      const initialized = reply({
        serverInfo: { name: "tools", version: "1" },
        protocolVersion: "2025-11-25",
        instructions: "👩‍💻",
      });
      initialized.headers.set("MCP-Session-Id", "sid-" + ++sessions);
      return initialized;
    }
    if (method === "tools/list")
      return reply({
        tools: [
          {
            name: "lookup",
            annotations: { readOnlyHint: true },
            inputSchema: {
              $schema: "http://json-schema.org/draft-07/schema#",
              type: "object",
              required: ["key"],
              properties: {
                key: { type: "string", pattern: "^[a-z]+(?:-[a-z]+)*$" },
              },
            },
          },
        ],
        nextCursor: null,
      });
    if (method !== "tools/call" || params.name !== "lookup")
      throw Error("Unexpected MCP method");
    calls++;
    expect(r.headers.get("MCP-Session-Id")).toBe("sid-" + sessions);
    if (expired > 0) {
      expired--;
      return new Response(null, { status: 404 });
    }
    return reply({ structuredContent: { found: params.arguments.key } });
  });
  try {
    const sid = randomBytes(32).toString("hex");
    await db
      .prepare("INSERT INTO web_sessions VALUES(?,'tester',?)")
      .bind(sha(sid), Date.now() + 60000)
      .run();
    async function manage(path: string, method = "GET", body?: object) {
      const res = await mf.dispatchFetch(origin + "/api/me/upstreams" + path, {
        method,
        headers: {
          Cookie: "__Host-hub=" + sid,
          Origin: origin,
          "X-CSRF-Token": sha("csrf:" + sid),
        },
        body: body ? JSON.stringify(body) : null,
      });
      expect(res.status).toBe(
        method === "DELETE" ? 204 : path === "" ? 201 : 200,
      );
      return res.status === 204 ? null : JSON.parse(await res.text());
    }
    expect(
      await manage("/probe", "POST", {
        endpoint_url: "https://tools.example.com/publicdemo",
      }),
    ).toEqual({
      auth_kind: "none",
      name: "tools",
      version: "1",
      protocolVersion: "2025-11-25",
      toolCount: 1,
      hasMore: false,
    });
    for (const slug of ["publicdemo", "remote"]) {
      await manage("", "POST", {
        slug,
        name: slug,
        endpoint_url: "https://tools.example.com/" + slug,
        ...(slug === "remote"
          ? { auth_kind: "bearer", bearer: "fixture" }
          : {}),
      });
      await vi.waitFor(
        async () =>
          expect(await manage("/" + slug)).toMatchObject({
            review_status: "approved",
            blocked: null,
            count: 1,
          }),
        { timeout: 3000, interval: 25 },
      );
    }
    const path = "/mcp/remote";
    const token = "mcp_oat_" + randomBytes(32).toString("base64url");
    await db.batch([
      db
        .prepare(
          "INSERT INTO oauth_grants(id,client_id,resource,scope,redirect_uri,challenge,created_at,expires_at,upstream_id) SELECT 'external','client',?,'mcp:use','','',0,9999999999999,id FROM upstreams WHERE slug='remote'",
        )
        .bind(origin + path),
      db
        .prepare(
          "INSERT INTO oauth_tokens VALUES(?,'external','access',9999999999999,NULL)",
        )
        .bind(sha(token)),
    ]);
    const direct = () =>
      rpc(path, { Authorization: "Bearer " + token }, "lookup", {
        key: "one-two",
      });
    const found = await rpc("/mcp", {}, "search_tools", { service: "remote" });
    expect(
      JSON.parse(await found.text()).result.structuredContent.items,
    ).toMatchObject([{ id: "remote.lookup" }]);
    expired = 1;
    const root = await rpc("/mcp", {}, "run_code", {
      code: 'return await hub.remote.lookup({key:"one-two"})',
    });
    expect(
      JSON.parse(await root.text()).result.structuredContent.value,
    ).toMatchObject({ found: "one-two" });
    async function lookup() {
      expect(
        JSON.parse(await (await direct()).text()).result.structuredContent,
      ).toMatchObject({ found: "one-two" });
    }
    expect(calls).toBe(2);
    expired = 1;
    await lookup();
    expect(calls).toBe(4);
    expired = 2;
    expect(JSON.parse(await (await direct()).text()).result.isError).toBe(true);
    expect(calls).toBe(6);
    expect(
      await db
        .prepare("SELECT session_id FROM upstreams WHERE slug='remote'")
        .first("session_id"),
    ).toBeNull();
    outage = true;
    expect(await manage("/remote/sync", "POST")).toMatchObject({
      blocked: "REVIEW_REQUIRED",
      last_sync_error: expect.stringContaining("502"),
    });
    expect((await direct()).status).toBe(503);
    outage = false;
    expect(await manage("/remote/sync", "POST")).toMatchObject({
      blocked: null,
      auto_review_count: 1,
    });
    await lookup();
    await manage("/remote", "PATCH", { enabled: false });
    expect(JSON.parse(await (await direct()).text()).error.data.code).toBe(
      "DISABLED",
    );
    await manage("/remote", "DELETE");
    for (const query of [
      "SELECT id FROM oauth_grants WHERE id='external'",
      "SELECT grant_id FROM oauth_tokens WHERE grant_id='external'",
    ])
      expect(await db.prepare(query).first()).toBeNull();
    expect((await direct()).status).toBe(404);
    expect(calls).toBe(7);
  } finally {
    await mf.dispose();
  }
});
it("workerd: separates authenticated probes, script errors, child validation and successful spills", async () => {
  const { mf, oauth, db, rpc } = await fixture();
  try {
    const get = (method: string) =>
      mf.dispatchFetch(origin + "/mcp", { method, headers: oauth("/mcp") });
    const log = async (res: {
      headers: { get(name: string): string | null };
    }) => {
      const id = res.headers.get("X-Call-Id");
      const read = () =>
        db
          .prepare(
            "SELECT status,http_status,failure_stage,error_fingerprint,flags,meta_json,overflow_state,delivery_status FROM call_logs WHERE id=?",
          )
          .bind(id)
          .first();
      await expect.poll(read).not.toBeNull();
      return (await read()) as any;
    };
    expect((await mf.dispatchFetch(origin + "/mcp")).status).toBe(401);
    expect(
      (
        await mf.dispatchFetch(origin + "/mcp", {
          headers: { Origin: "https://invalid.example" },
        })
      ).status,
    ).toBe(403);
    expect(
      await db.prepare("SELECT count(*) FROM call_logs").first("count(*)"),
    ).toBe(0);
    const probe = await get("GET");
    expect(probe.status).toBe(405);
    expect(probe.headers.get("Allow")).toBe("POST");
    expect(await log(probe)).toMatchObject({
      status: "ok",
      http_status: 405,
      failure_stage: null,
      error_fingerprint: null,
      flags: 0,
    });
    expect(await log(await get("PUT"))).toMatchObject({
      status: "error",
      failure_stage: "upstream_gate",
      error_fingerprint: expect.any(String),
      flags: 0,
    });
    expect((await log(await get("GET"))).flags).toBe(0);
    const bad = await log(await get("POST"));
    expect(bad.status).toBe("error");
    expect(bad.flags & 2).toBe(2);
    const run = async (code: string) =>
      log(await rpc("/mcp", {}, "run_code", { code }));
    const compile = await run("return )");
    const parse = await run('return JSON.parse("private-marker")');
    const child = await run(
      'return await hub.tomato_novel.post_community({action:"add_book_review"})',
    );
    expect([
      compile.failure_stage,
      parse.failure_stage,
      child.failure_stage,
    ]).toEqual(["compile", "runtime_parse", "child_validation"]);
    expect(
      new Set([compile, parse, child].map((r) => r.error_fingerprint)).size,
    ).toBe(3);
    expect(JSON.parse(child.meta_json).failed_child).toEqual({
      tool: "tomato-novel.post_community",
      code: "INVALID_ARGUMENTS",
    });
    expect(JSON.stringify(parse)).not.toContain("private-marker");
    const caught = "try{await hub.ai.echo({})}catch{};";
    expect(await run(caught + "return 1")).toMatchObject({
      status: "ok",
      failure_stage: null,
      error_fingerprint: null,
    });
    const missing = await run(
      caught + 'await hub.files.get_file({file_id:"f_0123456789ab"})',
    );
    expect(JSON.parse(missing.meta_json).failed_child).toEqual({
      tool: "files.get_file",
      code: "NOT_FOUND",
    });
    const big = 'await hub.tomato_novel.search_books({query:"BIG",limit:50})';
    const overflow = await run(big);
    expect(overflow).toMatchObject({
      failure_stage: "delivery",
      delivery_status: "failed",
      error_fingerprint: expect.any(String),
    });
    const later = await run(caught + big);
    expect(later.error_fingerprint).toBe(overflow.error_fingerprint);
    expect(JSON.parse(later.meta_json).failed_child).toEqual({
      tool: "tomato-novel.search_books",
      code: "RESULT_TOO_LARGE",
    });
    expect(await run('return "x".repeat(45000)')).toMatchObject({
      status: "ok",
      failure_stage: null,
      error_fingerprint: null,
      overflow_state: "saved",
      delivery_status: "overflow",
    });
  } finally {
    await mf.dispose();
  }
});

it.concurrent.each(["tomato-novel", "files", "ai", "bilibili", "netease-music"])("workerd: %s discovery detail pages stay within the structured budget", async (service) => {
  const { mf, rpc } = await fixture();
  try {
    const expected = catalog
      .find((e) => e.slug === service)!
      .tools.map((t) => service + "." + t.name);
    async function readPage(args: object) {
      const wire = await (
        await rpc("/mcp", {}, "search_tools", { service, ...args })
      ).arrayBuffer();
      const page = JSON.parse(new TextDecoder().decode(wire)).result
        .structuredContent;
      const measurement = measureSearchPage(page, wire);
      expect(measurement.pageBytes).toBeLessThan(24576);
      if ("detail" in args) {
        expect(page.notice).toBeUndefined();
        for (const item of page.items) {
          expect(item).toMatchObject({
            call: expect.stringMatching(/^hub\./),
            inputSchema: { type: "object" },
            output: expect.any(String),
          });
          for (const k of ["signature", "outputSchema", "input"])
            expect(item).not.toHaveProperty(k);
        }
      } else {
        for (const item of page.items)
          expect(item).toMatchObject({
            id: expect.any(String),
            title: expect.any(String),
            signature: expect.any(String),
            description: expect.stringMatching(/只读|写入/),
          });
      }
      return {
        ids: page.items.map((i: { id: string }) => i.id) as string[],
        next: page.next_cursor as string | null,
        ...measurement,
      };
    }
    const compact = await readPage({});
    expect(compact.ids.toSorted()).toEqual(expected.toSorted());
    const details = [];
    for (const id of expected) {
      const result = await readPage({ detail: true, tool: id });
      expect(result.ids).toEqual([id]);
      details.push(result);
    }
    const pages = [],
      seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await readPage({
        detail: true,
        ...(cursor ? { cursor } : {}),
      });
      expect(page.ids.length).toBeGreaterThan(0);
      seen.push(...page.ids);
      pages.push(page);
      cursor = page.next;
      expect(seen.length).toBeLessThanOrEqual(expected.length);
    } while (cursor);
    expect(seen.toSorted()).toEqual(expected.toSorted());
    const capture = service === "files"
      ? process.env.FILES_DISCOVERY_CAPTURE
      : service === "tomato-novel"
        ? process.env.TOMATO_DISCOVERY_CAPTURE
        : undefined;
    if (capture)
      writeFileSync(
        capture,
        JSON.stringify({ compact, details, pages }),
      );
  } finally {
    await mf.dispose();
  }
});
it("workerd: logging and compressed payload counters survive D1 triggers and cascade", async () => {
  const { mf, db, rpc } = await fixture();
  try {
    const res = await rpc("/mcp", {}, "run_code", {
      code: "return await hub.ai.echo({message:'hello'})",
    });
    await res.text();
    await expect
      .poll(() =>
        db.prepare("SELECT payload_rows FROM obs_quota").first("payload_rows"),
      )
      .toBe(2);
    const trace = res.headers.get("X-Trace-Id");
    expect(trace).toMatch(/^t_\w{12}$/);
    const quota = await db
      .prepare(
        "SELECT log_rows,payload_rows,payload_bytes,(SELECT sum(stored_bytes) FROM call_payloads) AS bytes FROM obs_quota",
      )
      .first();
    expect(quota).toMatchObject({
      log_rows: 2,
      payload_rows: 2,
      payload_bytes: quota?.bytes,
    });
    expect(Number(quota?.bytes)).toBeGreaterThan(0);
    const {createReport,readReport}=await import("../../gateway/observability/store");
    const storage=db as unknown as D1Database;
    const owner={scopeEndpoint:null,endpoint:"/mcp",credential_id:"test",auth_label:"test",build_version:null,mcp_version:null};
    const report=await createReport(storage,owner,{title:"fixture",summary:"trace",outcome:"suggestion",trace_ids:[trace!]});
    await db
      .prepare("DELETE FROM call_logs WHERE trace_id=?")
      .bind(trace)
      .run();
    expect(await db.prepare("SELECT * FROM obs_quota").first()).toMatchObject({
      log_rows: 0,
      payload_rows: 0,
      payload_bytes: 0,
      evidence_rows:2,
    });
    expect((await readReport(storage,owner,String(report.id)))?.evidence).toHaveLength(2);
  } finally {
    await mf.dispose();
  }
});
async function ownerReader(mf: Miniflare) {
  const db = await mf.getD1Database("DB");
  const sid = randomBytes(32).toString("hex");
  await db
    .prepare("INSERT INTO web_sessions VALUES(?,'tester',?)")
    .bind(sha(sid), Date.now() + 60000)
    .run();
  return async (path: string) => {
    const response = await mf.dispatchFetch(origin + "/api/me/" + path, {
      headers: { Cookie: "__Host-hub=" + sid },
    });
    expect(response.status).toBe(200);
    return JSON.parse(await response.text());
  };
}
it("workerd: owner logs expose only the current request's client hints and read older logs", async () => {
  const { mf, rpc, oauth, db } = await fixture();
  try {
    const path = "/mcp/ai";
    const client_label = "mcp_Desk/1 (Mac)";
    const mcp_version = "2025-11-25";
    await db
      .prepare("UPDATE oauth_clients SET name=? WHERE id='client'")
      .bind(client_label)
      .run();
    const init = await mf.dispatchFetch(origin + path, {
      method: "POST",
      headers: {
        ...oauth(path),
        "User-Agent": "Desk/1",
        Cookie: "fixture=private",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: mcp_version,
          capabilities: {},
          clientInfo: {
            name: "D\u0001esk",
            version: "v".repeat(80),
            extra: "private",
          },
        },
      }),
    });
    expect(init.status).toBe(200);
    const echo = await rpc(
      path,
      { "User-Agent": "A\tB" + "x".repeat(300) },
      "echo",
      { message: "hello" },
    );
    expect(echo.status).toBe(200);
    const call_id = echo.headers.get("X-Call-Id");
    const initId = init.headers.get("X-Call-Id");
    await expect
      .poll(() =>
        db
          .prepare("SELECT count(*) n FROM call_logs WHERE id IN (?,?)")
          .bind(initId, call_id)
          .first("n"),
      )
      .toBe(2);
    const raw = await db
      .prepare("SELECT meta_json FROM call_logs WHERE id=?")
      .bind(initId)
      .first<string>("meta_json");
    expect(JSON.parse(raw!)).toMatchObject({
      client_id: "client",
      user_agent: "Desk/1",
      client_info: { name: "Desk", version: "v".repeat(64) },
    });
    expect(raw?.includes(oauth(path).Authorization.slice(7))).toBe(false);
    expect(raw).not.toMatch(/authorization|cookie|private/i);
    const owner = await ownerReader(mf);
    expect((await owner("logs")).calls).toContainEqual(
      expect.objectContaining({ call_id, client_label, mcp_version }),
    );
    const { call } = await owner("logs/" + call_id);
    const hints = { client_id: "client", user_agent: "AB" + "x".repeat(254) };
    expect(call).toMatchObject({ client_label, mcp_version, ...hints });
    const meta = JSON.parse(JSON.parse(call.metadata_json).meta_json);
    expect(meta).toMatchObject(hints);
    expect(meta).not.toHaveProperty("client_info");
    await db
      .prepare("UPDATE call_logs SET meta_json='{}' WHERE id=?")
      .bind(call_id)
      .run();
    const legacy = (await owner("logs/" + call_id)).call;
    expect(legacy).toMatchObject({ client_label, mcp_version });
    expect(legacy).not.toHaveProperty("client_id");
    expect(legacy).not.toHaveProperty("user_agent");
  } finally {
    await mf.dispose();
  }
});
it("workerd: andon receipts, isolated snapshots and sandbox history", async () => {
  const { mf, rpc, db } = await fixture();
  try {
    const ajv = new Ajv2020({ strict: false });
    const definitions = (
      protocol(hub, "2026-07-28").control("tools/list", scope()) as any
    ).tools;
    const call = async (path: string, name: string, args: object = {}) => {
      const response = await rpc(path, {}, name, args);
      const result = JSON.parse(await response.text()).result;
      const data = JSON.parse(result.content[0].text);
      expect(data.call_meta.call_id).toBe(response.headers.get("X-Call-Id"));
      expect(data.call_meta.trace_id).toBe(response.headers.get("X-Trace-Id"));
      if (result.isError) expect(data.call_id).toBe(data.call_meta.call_id);
      else {
        expect(result.structuredContent).toEqual(data);
        const def = definitions.find((t: any) => t.name === name);
        if (def) {
          const check = ajv.compile(def.outputSchema);
          expect(check(data), JSON.stringify(check.errors)).toBe(true);
        }
      }
      return data;
    };
    const ai = "/mcp/ai",
      root = "/mcp";
    const bad = await call(ai, "echo", {});
    const good = await call(ai, "echo", {
      message: "业务原文 https://example.org/token?value=示例",
    });
    const search = await call(root, "search_tools", { query: "echo" });
    const call_id = good.call_meta.call_id;
    await expect
      .poll(() =>
        db
          .prepare(
            "SELECT count(*) n FROM call_payloads WHERE call_id IN (?,?,?)",
          )
          .bind(bad.call_id, call_id, search.call_meta.call_id)
          .first("n"),
      )
      .toBe(3);
    const inspect = (args: object, path = root) =>
      call(path, "inspect_calls", args);
    const owner = await ownerReader(mf);
    const searchId = search.call_meta.call_id;
    const visible = (await inspect({ call_id: searchId })).call;
    expect(Object.keys(visible)).toHaveLength(20);
    expect(visible.sections.sort()).toEqual(["args", "result"]);
    for (const section of visible.sections)
      expect(
        (await inspect({ call_id: searchId, section })).segment.total,
      ).toBeGreaterThan(0);
    const detail = await owner("logs/" + searchId);
    expect(
      JSON.parse(
        (await owner("logs/" + searchId + "?section=discovery")).segment.text,
      ),
    ).toEqual(detail.call.discovery);
    expect(detail.call.discovery).toMatchObject({
      stage: "full",
      candidates: expect.any(Array),
    });
    expect(detail.call.spans).toEqual(
      expect.arrayContaining([expect.objectContaining({ stage: "oauth" })]),
    );
    expect(
      (await owner("logs/" + bad.call_id)).call.occurrences_24h,
    ).toBeGreaterThan(0);
    const report = {
      title: "回显",
      outcome: "worked_around",
      summary: "更正参数",
      call_ids: [bad.call_id],
      workaround_call_ids: [call_id],
    };
    const { andon_id } = await call(ai, "report_andon", report);
    expect(andon_id).toMatch(/^a_\d{6}_.{4}$/);
    expect(await call(ai, "report_andon", report)).toMatchObject({
      andon_id,
      occurrence_count: 2,
    });
    const related = await call(ai, "report_andon", {
      ...report,
      workaround_call_ids: [],
    });
    expect(related.open_matches).toMatchObject([{ andon_id }]);
    expect((await owner("andon")).reports).toHaveLength(2);
    const first = await owner("andon?limit=1");
    const second = await owner("andon?limit=1&offset=" + first.next_offset);
    expect(first.reports).toHaveLength(1);
    expect(second.next_offset).toBeNull();
    expect(second.reports[0].andon_id).not.toBe(first.reports[0].andon_id);
    const caught = await call(root, "run_code", {
      code: `
      const codes=[];
      try{await hub.inspect_calls({resource:"andon",trace_id:"x"})}catch(e){codes.push(e.code)}
      try{await hub.report_andon({})}catch(e){codes.push(e.code)}
      return codes`,
    });
    expect(caught.value).toEqual(["INVALID_ARGUMENTS", "INVALID_ARGUMENTS"]);
    expect(
      (await inspect({ trace_id: good.call_meta.trace_id }, "/mcp/files"))
        .calls,
    ).toEqual([]);
    const { calls } = await inspect({ trace_id: good.call_meta.trace_id }, ai);
    expect(calls).toMatchObject([{ call_id, parent_id: null }]);
    expect(Object.keys(calls[0])).toHaveLength(13);
    for (const query of [{ call_id }, { call_id, section: "args" }])
      expect((await inspect(query, "/mcp/files")).code).toBe("NOT_FOUND");
    for (const query of [
      { resource: "calls" },
      { andon_id },
      { call_id, andon_id, section: "args" },
      { error_fingerprint: "x" },
      { call_id, section: "discovery" },
      { offset: 1 },
    ])
      expect((await inspect(query)).code).toBe("INVALID_ARGUMENTS");
    expect((await call("/mcp/files", "report_andon", report)).code).toBe(
      "INVALID_ARGUMENTS",
    );
    expect((await owner("andon/" + andon_id)).andon).toMatchObject({
      evidence: expect.arrayContaining([
        expect.objectContaining({ call: expect.objectContaining({ call_id }) }),
      ]),
      failure: [bad.call_id],
      workaround: [call_id],
      only_failure: [bad.call_id],
      only_workaround: [call_id],
    });
    const run = await call(root, "run_code", {
      code: `
 const data=await hub.ai.echo({message:'ok'});
 let caught;try{await hub.ai.echo({})}catch(err){caught=[err.call_id,Reflect.set(err,'call_id','x')]}
 const info=await hub.inspect_calls({call_id:caught[0]});
 const report=await hub.report_andon({title:'测试',summary:'建议',outcome:'suggestion',call_ids:[caught[0]],workaround_call_ids:[hub.calls()[0].call_id]});
 return [hub.trace_id,hub.calls(),caught,Object.isFrozen(hub.calls()),'call_meta' in data,info.call.call_id,report.andon_id]`,
    });
    const sub = run.call_meta.sub_calls;
    expect(run.value).toEqual([
      run.call_meta.trace_id,
      sub,
      [sub[1].call_id, false],
      true,
      false,
      sub[1].call_id,
      expect.stringMatching(/^a_/),
    ]);
    expect(sub.map((c: any) => c.tool)).toEqual([
      "ai.echo",
      "ai.echo",
      "hub.inspect_calls",
      "hub.report_andon",
    ]);
    const snapshot = (await owner("andon/" + run.value[6])).andon;
    expect(snapshot.evidence.map((e: any) => e.call.call_id).sort()).toEqual(
      sub
        .slice(0, 3)
        .map((c: any) => c.call_id)
        .sort(),
    );
    expect(snapshot.only_failure).toEqual([sub[1].call_id]);
    expect(snapshot.only_workaround).toEqual([sub[0].call_id]);
    const exact = await call(root, "run_code", {
      code: "return 'x'.repeat(32746)",
    });
    expect(exact.value.length).toBe(32746);
    expect(exact).not.toHaveProperty("overflow");
    const many = await call(root, "run_code", {
      code: "for(let i=0;i<8;i++){try{await hub.ai.echo(i?{message:'ok'}:{})}catch{}} return hub.calls()",
    });
    expect(many.call_meta.folded + many.call_meta.sub_calls.length).toBe(8);
    expect(many.call_meta.sub_calls).toContainEqual(many.value[0]);
    const slowest = [...many.value]
      .sort((a, b) => b.duration_ms - a.duration_ms)
      .slice(0, 3);
    expect(many.call_meta.sub_calls).toEqual(expect.arrayContaining(slowest));
    await db.prepare("DELETE FROM call_logs WHERE id=?").bind(call_id).run();
    const frozen = await owner(
      "andon/" + andon_id + "?call_id=" + call_id + "&section=args",
    );
    expect(JSON.parse(frozen.segment.text)).toEqual({ message: good.echo });
    expect(
      await db
        .prepare(
          "SELECT count(*) n FROM call_payloads JOIN call_logs ON id=call_id WHERE tool IN ('inspect_calls','report_andon')",
        )
        .first("n"),
    ).toBe(0);
  } finally {
    await mf.dispose();
  }
});
it("workerd: discovery-execution via 2025-11-25", async () => {
  const { mf, rpc, oauth, db } = await fixture();
  const limit = 5;
  try {
    for (const path of ["/mcp", "/mcp/ai"]) {
      expect(
        await db
          .prepare("SELECT resource FROM oauth_grants WHERE id=?")
          .bind(path)
          .first("resource"),
      ).toBe(origin + path);
      const response = await mf.dispatchFetch(origin + path, {
        method: "POST",
        headers: { ...oauth(path), "MCP-Protocol-Version": "2025-11-25" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      });
      expect(response.status).toBe(200);
      const tools = JSON.parse(await response.text()).result.tools;
      expect(tools.map((t: { name: string }) => t.name)).toEqual([
        ...(path === "/mcp" ? ["search_tools", "run_code"] : ["echo"]),
        "inspect_calls",
        "report_andon",
      ]);
    }
    const mismatch = await rpc("/mcp/ai", oauth("/mcp"), "echo", {
      message: "ping",
    });
    expect(mismatch.status).toBe(401);
    await mismatch.arrayBuffer();
    const defaultWire = await (await rpc("/mcp")).arrayBuffer();
    const defaultPage = JSON.parse(new TextDecoder().decode(defaultWire)).result
      .structuredContent;
    const initial = measureSearchPage(defaultPage, defaultWire);
    expect(initial.wireBytes).toBeGreaterThan(initial.pageBytes);
    expect(initial.remainingBytes).toBeGreaterThanOrEqual(0);
    const ids: string[] = [];
    let cursor: string | null = null;
    do {
      const response = await rpc("/mcp", {}, "search_tools", {
        limit,
        ...(cursor ? { cursor } : {}),
      });
      expect(response.status).toBe(200);
      const wire = await response.arrayBuffer();
      const page = JSON.parse(new TextDecoder().decode(wire)).result
        .structuredContent;
      const size = measureSearchPage(page, wire);
      expect(size.wireBytes).toBeGreaterThan(size.pageBytes);
      expect(size.remainingBytes).toBeGreaterThanOrEqual(0);
      expect(page.items.length).toBeGreaterThan(0);
      ids.push(...page.items.map((item: { id: string }) => item.id));
      cursor = page.next_cursor;
      expect(cursor).toBe(ids.length < toolCount ? String(ids.length) : null);
    } while (cursor);
    expect(ids.sort()).toEqual(
      catalog.flatMap((e) => e.tools.map((t) => e.slug + "." + t.name)).sort(),
    );
    const direct = await rpc("/mcp/ai", {}, "echo", { message: "ping" });
    // Miniflare rewraps Undici's stream. Read it before another await lets GC cancel it.
    expect(direct.status).toBe(200);
    const result = JSON.parse(await direct.text()).result.structuredContent;
    const root = await rpc("/mcp", {}, "run_code", {
      code: 'return await hub.ai.echo({message:"ping"})',
    });
    expect(root.status).toBe(200);
    expect(result).toMatchObject({ echo: "ping", service: "ai" });
    const viaRoot = JSON.parse(await root.text()).result.structuredContent
      .value;
    for (const value of [result, viaRoot])
      expect(new Date(value.freshness.fetched_at).toISOString()).toBe(
        value.freshness.fetched_at,
      );
    const { call_meta, ...business } = result;
    expect(call_meta.call_id).toBe(direct.headers.get("X-Call-Id"));
    expect(viaRoot).toEqual({
      ...business,
      freshness: {
        ...result.freshness,
        fetched_at: viaRoot.freshness.fetched_at,
      },
    });
  } finally {
    await mf.dispose();
  }
});
import { catalog, meta, toolCount } from "../../catalog";
describe("workerd: netease-music recognition", () => {
  let runtime: Awaited<ReturnType<typeof fixture>>;
  const sent: {
    url: string;
    cookie: boolean;
    zip: (string | null)[];
    body: Buffer;
  }[] = [];
  beforeAll(async () => {
    runtime = await fixture(async (r) => {
      sent.push({
        url: r.url,
        cookie: r.headers.has("cookie"),
        zip: ["content-encoding", "x-mg-zip", "x-aeapi"].map((k) =>
          r.headers.get(k),
        ),
        body: Buffer.from(await r.arrayBuffer()),
      });
      return Response.json({
        code: 200,
        data: {
          result: [
            {
              song: {
                id: 123,
                name: "录音",
                artists: [{ name: "甲" }],
                album: { name: "专辑" },
                private: "opaque",
              },
              startTime: 3123,
            },
          ],
        },
      });
    });
  });
  afterAll(async () => runtime?.mf.dispose());

  it("sends only the chosen window without cookies", async () => {
    const { rpc, oauth, db } = runtime;
    const path = "/mcp/netease-music";
    const call = async (name: string, args: object) =>
      JSON.parse(await (await rpc(path, {}, name, args)).text()).result;
    const put = async (name: string, bytes: Buffer) =>
      (
        await call("put_file", {
          name,
          content: bytes.toString("base64"),
          encoding: "base64",
        })
      ).structuredContent.file.file_id;
    const recognize = (file_id: string, engine = "auto") =>
      call("recognize_track", {
        file_id,
        engine,
        duration_sec: 2,
        offset_sec: 1,
      });
    const decrypt = (bytes: Buffer, key: string) => {
      const cipher = createDecipheriv("aes-128-ecb", Buffer.from(key), null);
      return Buffer.concat([cipher.update(bytes), cipher.final()]);
    };
    // Two alternating 625 Hz MPEG-2 Layer III frames, 16 kHz mono, 24 kb/s, reservoir disabled.
    const frame = Buffer.alloc(108);
    frame.write(
      "fff338c4000992c60400b80f04f6ff5ff81f30aa25ffab5ff6ff33fccff1fff1a7fffccff4ff5ff2bfebfe2aff1eff08bd7fe5531053514d0b8c40",
      "hex",
    );
    const second = Buffer.alloc(108);
    second.write(
      "fff338c4000992c60400b80f04f7ff57f81f308a257faf4ff7ff3ffcfff1cff1bffffcfff5ff4ff29fe9fe29ff1dff087d5fe5931053514d0b8c40",
      "hex",
    );
    const tag = Buffer.from("4944330400000000000400000000", "hex");
    const audio = await put(
      "tone.mp3",
      Buffer.concat([tag, ...Array(50).fill(Buffer.concat([frame, second]))]),
    );
    expect(
      (
        await rpc(path, oauth("/mcp/files"), "recognize_track", {
          file_id: audio,
        })
      ).status,
    ).toBe(401);

    expect(await recognize(audio)).toMatchObject({
      structuredContent: {
        engine: "fingerprint",
        format: "mp3",
        lane: "anon",
        matches: [{ id: "123", artists: ["甲"], start_time_ms: 3123 }],
      },
    });
    const fp = sent.shift()!;
    expect(fp.cookie).toBe(false);
    expect(fp.url).toBe(
      "https://interface.music.163.com/api/music/audio/match",
    );
    const form = new URLSearchParams(fp.body.toString());
    expect(Object.fromEntries(form)).toMatchObject({
      duration: "2",
      times: "1",
      decrypt: "1",
      algorithmCode: "shazam_v2",
    });
    const decoded = inflateSync(
      decrypt(Buffer.from(form.get("rawdata")!, "base64"), "4B97221F27F02907"),
    );
    expect(decoded.readFloatLE(35)).toBe(2);
    const bins = Array.from({ length: decoded.readUInt32LE(75) }, (_, i) =>
      decoded.readInt32LE(79 + 12 * i),
    );
    expect(bins).toContain(160);
    // AAC-LC silent ADTS frames at 16 kHz.
    const adts = Buffer.from("fff16040017ffc00002007".repeat(80), "hex");
    const m4a = await put("clip.m4a", await clipAac(adts, 0, 4));
    const aac = await put("tagged.aac", Buffer.concat([tag, tag, adts]));
    for (const id of [m4a, aac]) {
      const incompatible = await recognize(id, "fingerprint");
      expect(incompatible.isError).toBe(true);
      expect(JSON.parse(incompatible.content[0].text)).toMatchObject({
        code: "INVALID_ARGUMENTS",
        message: expect.stringContaining("unifymatch"),
      });
    }
    const queries = new Set<string>();
    for (const [id, format, engine] of [
      [m4a, "m4a", "auto"],
      [aac, "aac", "auto"],
      [aac, "aac", "unifymatch"],
      [audio, "mp3", "unifymatch"],
    ] as const) {
      expect((await recognize(id, engine)).structuredContent).toMatchObject({
        format,
        lane: "anon",
        engine: "unifymatch",
        matches: [{ album: "专辑" }],
      });
      const req = sent.shift()!;
      expect(req.cookie).toBe(false);
      expect(req.url).toBe(
        "https://interface3.music.163.com/eapi/music/hum/audio/unifymatch",
      );
      expect(req.zip).toEqual(["gzip", "gzip", "true"]);
      const encrypted = new URLSearchParams(
        gunzipSync(req.body).toString(),
      ).get("params")!;
      const [signed, json, digest] = decrypt(
        Buffer.from(encrypted, "hex"),
        "e82ckenh8dichen8",
      )
        .toString()
        .split("-36cd479b6b5-");
      expect(signed).toBe("/api/music/hum/audio/unifymatch");
      expect(digest).toBe(
        createHash("md5")
          .update("nobody" + signed + "use" + json + "md5forencrypt")
          .digest("hex"),
      );
      const payload = JSON.parse(json!);
      expect(payload).toMatchObject({
        recordAudioFormat: format === "mp3" ? "WAV" : "AAC",
        recordType: 10,
        algorithmCode: "ASR",
        algorithmVer: "1.0.0",
        identifyTab: "0",
        sceneParams: '{"code":2}',
        duration: 2,
      });
      expect(payload).not.toHaveProperty("audioSceneInformation");
      expect(queries.has(payload.queryId)).toBe(false);
      queries.add(payload.queryId);
      const clip = Buffer.from(payload.recordAudio, "base64");
      if (format === "mp3") {
        expect(clip.toString("ascii", 8, 12)).toBe("WAVE");
        expect(clip.readUInt32LE(40) / clip.readUInt32LE(28)).toBe(2);
        continue;
      }
      const input = new Input({
        formats: [MP4],
        source: new BufferSource(clip),
      });
      try {
        expect(await input.computeDuration()).toBeCloseTo(2, 0);
      } finally {
        input.dispose();
      }
    }
    await db
      .prepare(
        "UPDATE files SET size_bytes=8388609,max_bytes=8388609 WHERE id=?",
      )
      .bind(audio)
      .run();
    const large = await recognize(audio);
    expect(JSON.parse(large.content[0].text).code).toBe("LIMIT_EXCEEDED");
    expect(sent).toHaveLength(0);
  });
});

it("workerd: netease-music companion files share storage, quota and resource boundaries", async () => {
  const { mf, rpc, oauth, db } = await fixture();
  const path = "/mcp/netease-music";
  const call = async (name: string, args: object) =>
    JSON.parse(await (await rpc(path, {}, name, args)).text()).result;
  try {
    for (const [to, from] of [
      [path, "/mcp/files"],
      ["/mcp/files", path],
      [path, "/mcp"],
    ] as const)
      expect(
        (
          await rpc(to, oauth(from), "put_file", {
            name: "a.txt",
            content: "abc",
          })
        ).status,
      ).toBe(401);
    for (const [to, name] of [
      ["/mcp/tomato-novel", "put_file"],
      [path, "delete_files"],
      [path, "list_files"],
      [path, "list_links"],
      ["/mcp/tomato-novel", "list_links"],
    ] as const)
      expect(
        JSON.parse(await (await rpc(to, {}, name)).text()).error.code,
      ).toBe(-32602);
    await db
      .prepare("UPDATE oauth_grants SET scope='offline_access' WHERE id=?")
      .bind(path)
      .run();
    expect(
      (await rpc(path, {}, "put_file", { name: "a.txt", content: "abc" }))
        .status,
    ).toBe(401);
    await db
      .prepare(
        "UPDATE oauth_grants SET scope='mcp:use offline_access' WHERE id=?",
      )
      .bind(path)
      .run();
    const saved = (await call("put_file", { name: "a.txt", content: "abc" }))
      .structuredContent;
    expect(saved.file.source_service).toBe("files");
    expect(saved.link).toBeUndefined();
    const ref = { file_id: saved.file.file_id };
    expect(
      (await call("get_file", ref)).structuredContent.file.size_bytes,
    ).toBe(3);
    expect(
      (await call("create_link", ref)).structuredContent.link.link_id,
    ).toBeTruthy();
    expect(
      (await call("fetch_file", { url: "https://source.example.com/document" }))
        .structuredContent.file.size_bytes,
    ).toBeGreaterThan(0);
    expect(
      (await call("fetch_file", { url: "http://127.0.0.1/" })).isError,
    ).toBe(true);
    const { file_id } = (
      await call("create_upload", {
        name: "b.txt",
        mime_type: "text/plain",
        size_bytes: 3,
      })
    ).structuredContent;
    const key = await db
      .prepare("SELECT object_key FROM files WHERE id=?")
      .bind(file_id)
      .first<string>("object_key");
    const bucket = await mf.getR2Bucket("FILES");
    await bucket.put(key!, "ab");
    const mismatch = await rpc(path, {}, "complete_upload", { file_id });
    expect(mismatch.headers.has("Retry-After")).toBe(false);
    const failed = ((await mismatch.json()) as any).result;
    expect(failed.isError).toBe(true);
    const detail = JSON.parse(failed.content[0].text);
    expect(detail.retryable).toBe(false);
    expect(detail.message).not.toContain("list_files");
    await bucket.put(key!, "abc");
    expect(
      (await call("complete_upload", { file_id })).structuredContent.file
        .file_id,
    ).toBe(file_id);
    await db
      .prepare(
        `WITH RECURSIVE slots(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM slots WHERE n<103)
      INSERT INTO files(id,object_key,name,mime_type,kind,source_service,state,max_bytes,created_at,expires_at,upload_until)
      SELECT 'reserved'||n,'pending/'||n,name,mime_type,kind,source_service,'pending',min(104857600,10737418240-(n-1)*104857600-(SELECT sum(max_bytes) FROM files)),created_at,expires_at,upload_until FROM slots,files WHERE id=?`,
      )
      .bind(file_id)
      .run();
    for (const to of [path, "/mcp/files"]) {
      const result = JSON.parse(
        await (
          await rpc(to, {}, "put_file", { name: "a.txt", content: "x" })
        ).text(),
      ).result;
      expect(JSON.parse(result.content[0].text).code).toBe("LIMIT_EXCEEDED");
    }
  } finally {
    await mf.dispose();
  }
});

it("workerd: netease-music binds verified media once without links or forwarded sessions", async () => {
  const path = "/mcp/netease-music",
    calls: string[] = [];
  const success = btoa('{"code":200}');
  let owner = 42,
    reject = false,
    short = false,
    callbackRetMsg: string | undefined = success;
  const { mf, rpc, db } = await fixture(async (r) => {
    const url = new URL(r.url);
    const route = url.pathname;
    calls.push(route);
    if (url.hostname.endsWith(".127.net")) {
      if (
        r.headers.has("cookie") ||
        !r.headers.has("x-nos-token") ||
        url.protocol !== "https:"
      )
        throw Error("bad NOS headers");
      const size = (await r.arrayBuffer()).byteLength;
      if (reject)
        return new Response(null, {
          status: 307,
          headers: { Location: "https://source.example.com/document" },
        });
      const offset = short ? size - 1 : size;
      return Response.json(
        route.startsWith("/yyimgs/")
          ? { offset, callbackRetMsg, context: "fixture", requestId: "fixture" }
          : { offset },
      );
    }
    if (route === "/eapi/v6/playlist/detail")
      return Response.json({ code: 200, playlist: { id: 7, userId: owner } });
    if (route === "/weapi/nos/token/alloc")
      return Response.json({
        code: 200,
        result: {
          objectKey: "object",
          docId: "1234567890123456789",
          resourceId: "9",
          token: "synthetic",
        },
      });
    if (route === "/eapi/cloud/upload/check")
      return Response.json({ code: 200, needUpload: true, songId: 8 });
    if (route === "/eapi/upload/cloud/info/v2")
      return Response.json({ code: 200, songId: 11 });
    if (
      [
        "/weapi/playlist/cover/update",
        "/eapi/user/avatar/upload/v1",
        "/eapi/cloud/pub/v2",
      ].includes(route)
    )
      return Response.json({ code: 200 });
    throw Error("unexpected upstream");
  });
  try {
    await createAppAccountPort(
      { DB: db as unknown as D1Database, CREDENTIAL_ENC_KEY: fixtureKey },
      "netease-music",
      accountSchemas,
    ).connectCookie(async () => ({
      account_id: "42",
      display_name: null,
      credentials: { MUSIC_U: "synthetic-only-value" },
    }));
    const call = async (name: string, args: object) =>
      JSON.parse(await (await rpc(path, {}, name, args)).text()).result;
    const put = async (name: string, mime_type: string, content: string) =>
      (await call("put_file", { name, mime_type, content, encoding: "base64" }))
        .structuredContent.file.file_id;
    const png =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
    const file_id = await put("image.png", "image/png", png);
    const cover = { action: "update_cover", playlist_id: "7", file_id };
    owner = 1;
    expect((await call("manage_playlist", cover)).isError).toBe(true);
    expect(calls.splice(0)).toEqual(["/eapi/v6/playlist/detail"]);
    owner = 42;
    const avatar = { action: "update_avatar", file_id, confirm_avatar: true };
    for (const invalid of [
      await put("bad.jpg", "image/jpeg", png),
      await put("bad.png", "image/png", "YWJj"),
    ]) {
      expect(
        (await call("update_library", { ...avatar, file_id: invalid })).isError,
      ).toBe(true);
    }
    await db
      .prepare(
        "UPDATE files SET size_bytes=2097153,max_bytes=2097153 WHERE id=?",
      )
      .bind(file_id)
      .run();
    const oversized = await call("update_library", avatar);
    expect(JSON.parse(oversized.content[0].text).code).toBe("LIMIT_EXCEEDED");
    await db
      .prepare("UPDATE files SET size_bytes=?,max_bytes=? WHERE id=?")
      .bind(
        Buffer.from(png, "base64").length,
        Buffer.from(png, "base64").length,
        file_id,
      )
      .run();
    expect(calls).toEqual([]);
    const image = ["/weapi/nos/token/alloc", "/yyimgs/object"];
    expect((await call("manage_playlist", cover)).structuredContent.id).toBe(
      "7",
    );
    expect(calls.splice(0)).toEqual([
      "/eapi/v6/playlist/detail",
      ...image,
      "/weapi/playlist/cover/update",
    ]);
    expect((await call("update_library", avatar)).structuredContent.id).toBe(
      "42",
    );
    expect(calls.splice(0)).toEqual([...image, "/eapi/user/avatar/upload/v1"]);
    short = true;
    expect((await call("manage_playlist", cover)).isError).toBe(true);
    expect(calls.splice(0)).toEqual(["/eapi/v6/playlist/detail", ...image]);
    short = false;
    for (const invalid of [
      btoa('{"code":403}'),
      undefined,
      "!",
      "A".repeat(4100),
      btoa("invalid"),
    ]) {
      callbackRetMsg = invalid;
      expect((await call("update_library", avatar)).isError).toBe(true);
      expect(calls.splice(0)).toEqual(image);
    }
    callbackRetMsg = success;
    reject = true;
    expect((await call("update_library", avatar)).isError).toBe(true);
    expect(calls.splice(0)).toEqual(image);
    reject = false;
    const song = await put(
      "sample.mp3",
      "audio/mpeg",
      Buffer.from([255, 251, 144, 0, ...Array(413).fill(0)]).toString("base64"),
    );
    expect(
      (
        await call("manage_cloud", {
          action: "upload",
          file_id: song,
          confirm_upload: true,
        })
      ).structuredContent.id,
    ).toBe("11");
    expect(calls).toEqual([
      "/eapi/cloud/upload/check",
      "/weapi/nos/token/alloc",
      "/jd-musicrep-privatecloud-audio-public/object",
      "/eapi/upload/cloud/info/v2",
      "/eapi/cloud/pub/v2",
    ]);
    expect(
      await db.prepare("SELECT count(*) n FROM file_links").first("n"),
    ).toBe(0);
  } finally {
    await mf.dispose();
  }
});

it("workerd: netease-music discovery-execution, playback privacy and uncertain writes", async () => {
  const marker = "synthetic-media-marker";
  let writes = 0,
    business = 0,
    plays = 0,
    sdkMode: "normal" | "malformed" | "timeout" = "normal";
  const { mf, rpc, db, oauth } = await fixture(async (r) => {
    const path = new URL(r.url).pathname;
    business++;
    if (path === "/eapi/song/enhance/player/url/v1") {
      plays++;
      return Response.json({
        code: 200,
        data: [
          {
            code: 200,
            id: 5,
            url: "https://media.example/" + marker,
            freeTrialInfo: { start: 3, end: 9 },
            level: "standard",
            expi: 60,
            size: 123,
            md5: "synthetic",
          },
        ],
      });
    }
    if (path === "/weapi/msg/private/history")
      return Response.json(sdkMode === "malformed" ? { code: 200, msgs: {} } : {
        code: 200,
        more: false,
        msgs: [
          {
            id: 5,
            fromUser: { userId: 6, avatarUrl: "hidden-avatar" },
            msg: JSON.stringify({ msg: marker, ipLocation: "hidden-location" }),
            time: 10,
          },
        ],
      });
    if (path === "/weapi/cloud/user/song/match")
      return Response.json({ code: 400, data: false });
    if (path === "/weapi/playlist/create") {
      writes++;
      if (sdkMode === "timeout")
        return new Response(null, { status: 504, headers: { "Retry-After": "3" } });
      return new Response("invalid");
    }
    throw Error("unexpected upstream");
  });
  try {
    const service = "netease-music",
      path = "/mcp/" + service;
    expect((await rpc(path, oauth("/mcp"), "get_account_status")).status).toBe(
      401,
    );
    expect((await rpc("/mcp", oauth(path))).status).toBe(401);
    for (const [tool, args, field] of [
      ["search_music", { mode: "tracks" }, "query"],
      ["get_track", { view: "detail", track_id: "123" }, "track_ids"],
      [
        "manage_playlist",
        { action: "delete", playlist_id: "123" },
        "confirm_delete",
      ],
      [
        "manage_playlist",
        { action: "create", name: "demo", privacy: "public" },
        "confirm_public",
      ],
      ["manage_cloud", { action: "delete", song_ids: ["1"] }, "confirm_delete"],
      [
        "manage_cloud",
        { action: "upload", file_id: "f_aaaaaaaaaaaa" },
        "confirm_upload",
      ],
      ["update_library", { action: "follow_user", id: "1" }, "confirm_follow"],
      [
        "update_library",
        { action: "update_avatar", file_id: "f_aaaaaaaaaaaa" },
        "confirm_avatar",
      ],
      [
        "update_playlist_tracks",
        {
          action: "remove",
          playlist_id: "1",
          track_ids: Array.from({ length: 21 }, (_, i) => String(i + 1)),
        },
        "confirm_bulk",
      ],
      ["revoke_link", {}, "link_id"],
    ] as const) {
      const slug = tool === "revoke_link" ? "files" : service;
      const direct = JSON.parse(
        await (await rpc("/mcp/" + slug, {}, tool, args)).text(),
      ).result;
      const script = JSON.parse(
        await (
          await rpc("/mcp", {}, "run_code", {
            code: `try{await hub.call("${slug}","${tool}",${JSON.stringify(args)})}catch(e){return e.message}`,
          })
        ).text(),
      ).result;
      for (const hint of [
        JSON.parse(direct.content[0].text).message,
        script.structuredContent?.value,
      ]) {
        expect(hint, tool).toContain(field);
        if (field.startsWith("confirm_")) {
          expect(hint).toMatch(/向用户确认/);
          expect(hint).not.toMatch(/true/i);
        }
      }
    }
    expect(business).toBe(0);
    const probe = await rpc(path, {}, "get_account_status");
    expect(
      JSON.parse(await probe.text()).result.structuredContent,
    ).toMatchObject({ connected: false, snapshots: [] });
    const expected = catalog
      .find((e) => e.slug === service)!
      .tools.map((t) => service + "." + t.name);
    async function discover(args: object) {
      const wire = await (
        await rpc("/mcp", {}, "search_tools", { service, ...args })
      ).arrayBuffer();
      const page = JSON.parse(new TextDecoder().decode(wire)).result
        .structuredContent;
      const measurement = measureSearchPage(page, wire);
      expect(measurement.pageBytes).toBeLessThan(24576);
      expect(measurement.wireBytes).toBeGreaterThan(measurement.pageBytes);
      return {
        ids: page.items.map((t: { id: string }) => t.id) as string[],
        next: page.next_cursor as string | null,
        measurement,
      };
    }
    const compact = await discover({});
    expect(compact.next).toBeNull();
    expect(compact.ids.toSorted()).toEqual(expected.toSorted());
    const details = [];
    for (const id of expected) {
      const result = await discover({ tool: id.split(".")[1], detail: true });
      expect(result.ids).toEqual([id]);
      details.push({ id, ...result.measurement });
    }
    const pages = [],
      seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await discover({
        detail: true,
        ...(cursor ? { cursor } : {}),
      });
      seen.push(...page.ids);
      pages.push(page.measurement);
      cursor = page.next;
      expect(seen.length).toBeLessThanOrEqual(expected.length);
    } while (cursor);
    expect(seen.toSorted()).toEqual(expected.toSorted());
    if (process.env.NETEASE_DISCOVERY_CAPTURE)
      writeFileSync(
        process.env.NETEASE_DISCOVERY_CAPTURE,
        JSON.stringify({ compact: compact.measurement, details, pages }),
      );
    const music = await mf.getD1Database("NETEASE_DB"),
      tomato = await mf.getD1Database("TOMATO_DB");
    await tomato.exec(
      "CREATE TABLE music_sentinel(id INTEGER); INSERT INTO music_sentinel VALUES(1)",
    );
    const port = createAppAccountPort(
      { DB: db as unknown as D1Database, CREDENTIAL_ENC_KEY: fixtureKey },
      service,
      accountSchemas,
    );
    await port.connectCookie(async () => ({
      account_id: "42",
      display_name: null,
      credentials: { MUSIC_U: "synthetic-only-value" },
    }));
    const input = {
      view: "playback_url",
      track_ids: ["5", "5", "7"],
      quality: "lossless",
    };
    const invoke = (root: boolean, name: string, args: object) =>
      root
        ? rpc("/mcp", {}, "run_code", {
            code:
              "return await hub.netease_music." +
              name +
              "(" +
              JSON.stringify(args) +
              ")",
          })
        : rpc(path, {}, name, args);
    for (const root of [false, true]) {
      const messages = await invoke(root, "list_messages", {
        view: "private_history",
        uid: "6",
      });
      expect(messages.headers.get("X-MCP-Cache")).toBe("bypass");
      const raw = await messages.text();
      expect(raw).not.toMatch(/hidden-avatar|hidden-location/);
      const page = JSON.parse(raw).result.structuredContent;
      expect(root ? page.value : page).toMatchObject({
        items: [{ text: marker, author_id: "6" }],
        freshness: { ttl_sec: 0, cached: false },
        next_cursor: null,
      });
      const cloud = await invoke(root, "manage_cloud", {
        action: "match",
        song_id: "1",
        adjust_song_id: "2",
      });
      const error = JSON.parse(
        JSON.parse(await cloud.text()).result.content[0].text,
      );
      expect(error.retryable).toBe(false);
      expect(error.message).toContain('list_library(view="cloud")');
      const res = await invoke(root, "get_track", input);
      expect(res.headers.get("X-MCP-Cache")).toBe("bypass");
      const result = JSON.parse(await res.text()).result;
      const data = root
        ? result.structuredContent.value
        : result.structuredContent;
      expect(data).toMatchObject({
        lane: "user",
        stale: false,
        freshness: { cached: false, ttl_sec: 0 },
        playback: [
          {
            id: "5",
            is_trial: true,
            trial_start_ms: 3000,
            trial_end_ms: 9000,
            actual_quality: "standard",
            size_bytes: 123,
            expires_in_sec: 60,
            md5: "synthetic",
          },
          { id: "7", status: "missing", url: null },
        ],
      });
      expect(data.playback[0].url).toContain(marker);
      const failed = await invoke(root, "manage_playlist", {
        action: "create",
        name: "test",
      });
      expect(failed.headers.has("Retry-After")).toBe(false);
      const failure = JSON.parse(
        JSON.parse(await failed.text()).result.content[0].text,
      );
      expect(failure.retryable).toBe(false);
      expect(JSON.stringify(failure)).toContain("写入结果未确认");
      expect(JSON.stringify(failure)).not.toContain(marker);
    }
    await expect.poll(()=>db.prepare("SELECT count(*) n FROM call_logs l JOIN call_payloads p ON l.id=p.call_id WHERE tool='manage_cloud' AND upstream_code IS NOT NULL AND failure_stage LIKE 'music.%' AND d1_rows_read>0 AND spans_json LIKE '%music.cache.user%'").first("n")).toBe(2);
    await expect.poll(()=>db.prepare("SELECT count(*) n FROM call_logs l JOIN call_payloads p ON l.id=p.call_id WHERE tool='manage_playlist' AND spans_json LIKE '%music.lock.acquired%'").first("n")).toBe(2);
    expect(plays).toBe(2);
    expect(writes).toBe(2);
    const cases = [
      {
        slug: "tomato-novel", read: "search_books", write: "post_community",
        args: { query: "sdk", limit: 3 },
        expected: { books: ["7422707296066604000", "7422707296066604001", "7422707296066604002"].map(book_id => ({ book_id })) },
      },
      {
        slug: service, read: "get_track", write: "manage_playlist", args: input,
        expected: { playback: [{ id: "5" }, { id: "7", status: "missing" }] },
      },
    ];
    for (const route of ["/mcp", ...cases.map(c => "/mcp/" + c.slug)]) {
      const root = route === "/mcp";
      const client = new Client({ name: "business", version: "1" });
      let retry: string | null | undefined;
      try {
        await client.connect(new StreamableHTTPClientTransport(new URL(origin + route), {
          requestInit: { headers: oauth(route) },
          fetch: async (url, init) => {
            const response = await mf.dispatchFetch(String(url), init as any);
            retry = response.headers.get("Retry-After");
            return response as any;
          },
        }));
        const { tools } = await client.listTools();
        const check = (name: string, readOnlyHint: boolean) =>
          expect(tools.find(t => t.name === name)?.annotations).toMatchObject({ readOnlyHint });
        if (root) {
          check("search_tools", true);
          check("run_code", false);
        }
        const call = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });
        await expect(call("unknown_business_tool", {})).rejects.toMatchObject({ code: -32602 });
        for (const { slug, read, write, args, expected } of cases) {
          if (root) {
            const page = await call("search_tools", { service: slug, tool: read, detail: true });
            expect(page.structuredContent).toMatchObject({ items: [{ id: slug + "." + read }] });
          } else if (route === "/mcp/" + slug) {
            check(read, true);
            check(write, false);
            expect((await rpc(route, oauth("/mcp"), read, args)).status).toBe(401);
            expect((await rpc("/mcp", oauth(route))).status).toBe(401);
          } else continue;
          const result = root ? await call("run_code", {
            code: `return await hub.call("${slug}","${read}",${JSON.stringify(args)})`,
          }) : await call(read, args);
          expect(result.isError).not.toBe(true);
          expect(result.structuredContent).toMatchObject(root ? { value: expected } : expected);
        }
        if (route !== path) continue;
        sdkMode = "malformed";
        const malformed = await call("list_messages", { view: "private_history", uid: "6" });
        expect(malformed.isError).toBe(true);
        expect(malformed.structuredContent).toBeUndefined();
        sdkMode = "timeout";
        const before = business;
        const invalid = await call("manage_playlist", { action: "delete", playlist_id: "123" });
        expect(invalid.isError).toBe(true);
        expect(business - before).toBe(0);
        const uncertain = await call("manage_playlist", { action: "create", name: "fixture" });
        expect(uncertain.isError).toBe(true);
        expect(business - before).toBe(1);
        expect(writes).toBe(3);
        expect(retry).toBeNull();
        expect(JSON.stringify(uncertain.content)).toContain("写入结果未确认");
      } finally {
        await client.close();
      }
    }
    for (const [database, tables] of [
      [
        music,
        ["netease_app_state", "netease_cache", "netease_playlist_snapshots"],
      ],
      [
        db,
        [
          "call_logs",
          "usage_events",
          "usage_daily",
          "app_accounts",
          "app_auth_sessions",
        ],
      ],
    ] as const) {
      for (const table of tables) {
        const rows = await database.prepare("SELECT * FROM " + table).all();
        expect(JSON.stringify(rows.results).includes(marker)).toBe(false);
        if (["netease_cache", "netease_playlist_snapshots"].includes(table))
          expect(rows.results).toEqual([]);
      }
    }
    expect(
      await tomato.prepare("SELECT id FROM music_sentinel").first("id"),
    ).toBe(1);
  } finally {
    await mf.dispose();
  }
});

const placeholders = catalog
  .filter((e) => e.tools.map((t) => t.name).join() === "echo")
  .map((e) => e.slug);
it.concurrent.each(placeholders)(
  "workerd: %s echoes exact text and rejects invalid arguments",
  async (service) => {
    const { mf, rpc } = await fixture();
    try {
      const call = async (args: object) =>
        ((await (await rpc("/mcp/" + service, {}, "echo", args)).json()) as any)
          .result;
      for (const message of ["", " 你好 🌿\n"]) {
        const result = await call({ message });
        expect(result.structuredContent).toEqual({
          call_meta: expect.objectContaining({
            call_id: expect.stringMatching(/^c_/),
          }),
          echo: message,
          service,
          freshness: expect.objectContaining({ cached: false }),
        });
      }
      for (const args of [{}, { message: 1 }, { message: "ping", extra: true }])
        expect((await call(args)).isError).toBe(true);
    } finally {
      await mf.dispose();
    }
  },
);
const versions = [
  "2026-07-28",
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
  "2024-10-07",
];
const modern = "2026-07-28",
  prefix = "io.modelcontextprotocol/";
const metadata = {
  [prefix + "protocolVersion"]: modern,
  [prefix + "clientCapabilities"]: {},
};

const routes: [string, string, Record<string, unknown>][] = [
  ["/mcp", "search_tools", {}],
];
for (const e of catalog) {
  const path = "/mcp/" + e.slug;
  if (e.slug === "tomato-novel")
    routes.push([
      path,
      "get_book",
      {
        view: "resolve_link",
        url: "https://fanqienovel.com/page/7663395604340411416",
      },
    ]);
  else if (e.slug === "files") routes.push([path, "list_files", {}]);
  else if (e.slug === "netease-music")
    routes.push([
      path,
      "get_catalog_entity",
      { view: "resolve_link", link: "https://music.163.com/song?id=123" },
    ]);
  else if (placeholders.includes(e.slug))
    routes.push([path, "echo", { message: "ping" }]);
  else routes.push([path, "", {}]);
}
it.each(routes)(
  "workerd: six wire versions and SDK v1 at %s",
  async (path, name, args) => {
    const entry = catalog.find((e) => e.slug === path.slice(5));
    const count =
      path === "/mcp"
        ? 2 + platformTools.length
        : entry!.tools.length +
          platformTools.length +
          ("fileIO" in entry! && entry!.fileIO ? companionNames.size : 0);
    const { mf, oauth } = await fixture();
    const auth = oauth(path);
    try {
      const serverName = path === "/mcp" ? "mcp-hub" : path.slice(5);
      const url = origin + path;
      const cors = await mf.dispatchFetch(url, {
        method: "OPTIONS",
        headers: { Origin: origin },
      });
      expect(cors.status).toBe(204);
      for (const header of [
        "Mcp-Method",
        "Mcp-Name",
        "MCP-Protocol-Version",
        "MCP-Session-Id",
        "Authorization",

        "Content-Type",
        "Accept",
      ])
        expect(
          cors.headers.get("Access-Control-Allow-Headers")?.split(", "),
        ).toContain(header);
      const send = async (
        method: string,
        headers: Record<string, string>,
        params: object = {},
        notify = false,
      ) => {
        const r = await mf.dispatchFetch(url, {
          method: "POST",
          headers: {
            ...auth,
            ...headers,
            "Content-Type": "application/json",
            Accept: "application/json, text/event-stream",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: notify ? undefined : 7,
            method,
            params,
          }),
        });
        expect(r.headers.get("Cache-Control")).toBe("private, no-store");
        if (r.status === 202) {
          expect(await r.text()).toBe("");
          return { status: r.status };
        }
        const msg = (await r.json()) as any;
        if (notify) expect(msg).not.toHaveProperty("id");
        else expect(msg.id).toBe(7);
        return { status: r.status, ...msg };
      };
      for (const v of versions) {
        const current = v === modern;
        const call = async (
          method: string,
          params: Record<string, unknown> = {},
          notify = false,
        ) => {
          const headers: Record<string, string> = {
            "X-Test-IP": "192.0.2." + (versions.indexOf(v) + 1),
          };
          if (method !== "initialize" || current)
            headers["MCP-Protocol-Version"] = v;
          if (current) {
            headers["Mcp-Method"] = method;
            if (method === "tools/call")
              headers["Mcp-Name"] = String(params.name);
            params = { ...params, _meta: metadata };
          }
          const msg = await send(method, headers, params, notify);
          expect(msg.status, JSON.stringify(msg.error)).toBe(
            notify ? 202 : 200,
          );
          if (notify) return;
          if (current) {
            expect(msg.result.resultType).toBe("complete");
            expect(msg.result._meta[prefix + "serverInfo"]).toMatchObject({
              name: serverName,
              version: expect.any(String),
            });
            if (method !== "tools/call") {
              expect(msg.result.cacheScope).toBe("private");
              expect(
                Number.isInteger(msg.result.ttlMs) && msg.result.ttlMs >= 0,
              ).toBe(true);
            }
          } else
            for (const k of ["resultType", "ttlMs", "cacheScope"])
              expect(msg.result).not.toHaveProperty(k);
          return msg.result;
        };
        const hello = current
          ? await call("server/discover")
          : await call("initialize", {
              protocolVersion: v,
              capabilities: {},
              clientInfo: { name: "test", version: "1" },
            });
        if (!current) expect(hello.serverInfo.name).toBe(serverName);
        if (serverName === "tomato-novel")
          expect(hello.instructions).not.toContain("tomato-novel-mcp");
        if (path === "/mcp") {
          expect(hello.instructions).toContain("search_tools");
          expect(hello.instructions).toContain("run_code");
        }
        if (current)
          expect(hello).toMatchObject({
            supportedVersions: versions,
            capabilities: { tools: {} },
          });
        else {
          expect(hello.protocolVersion).toBe(v);
          await call("notifications/initialized", {}, true);
          expect(await call("ping")).toEqual({});
        }
        if (path === "/mcp" && (current || v === "2025-11-25")) {
          const expected = catalog.flatMap((e) =>
            e.tools.map((t) => e.slug + "." + t.name),
          );
          const ids: string[] = [];
          let cursor: string | undefined,
            maxBytes = 0;
          for (;;) {
            const { structuredContent: page } = await call("tools/call", {
              name: "search_tools",
              arguments: { detail: true, limit: 50, cursor },
            });
            expect(page.call_meta.call_id).toBeTruthy();
            const { pageBytes } = measureSearchPage(page);
            expect(pageBytes).toBeLessThanOrEqual(searchPageBudget);
            maxBytes = Math.max(maxBytes, pageBytes);
            ids.push(...page.items.map((item: { id: string }) => item.id));
            expect(ids.length).toBeLessThanOrEqual(expected.length);
            if (page.next_cursor === null) break;
            expect(Number(page.next_cursor)).toBeGreaterThan(
              Number(cursor ?? 0),
            );
            expect(Number(page.next_cursor)).toBe(ids.length);
            cursor = page.next_cursor;
          }
          expect(ids.sort()).toEqual(expected.sort());
          console.info("discovery detail max bytes", v, maxBytes);
        }
        const tools = (await call("tools/list")).tools;
        expect(tools).toHaveLength(count);
        for (const item of tools.slice(-platformTools.length))
          expect(item.description).toMatch(
            path === "/mcp" ? /本人各入口/ : /本入口.*伴随工具/,
          );
        const structured = v >= "2025-06-18";
        if (path === "/mcp") {
          if (structured)
            expect(tools[0].outputSchema.required).toEqual([
              "items",
              "total",
              "limit",
              "returned",
              "cursor",
              "next_cursor",
              "service_instructions",
            ]);
          expect(tools[0].inputSchema.properties.limit.maximum).toBe(50);
          expect(tools[0].inputSchema.properties.cursor.type).toBe("string");
          expect(tools[0].inputSchema.$schema).toBe("https://json-schema.org/draft/2020-12/schema");
          expect(JSON.stringify(tools[0])).not.toContain("9007199254740991");
        }
        expect(!!tools.at(-1).title).toBe(structured);
        expect(!!tools.at(-1).annotations).toBe(v >= "2025-03-26");
        expect(!!tools.at(-1).outputSchema).toBe(structured);
        if (!name) continue;
        const result = await call("tools/call", { name, arguments: args });
        expect(result.isError, JSON.stringify(result.content)).not.toBe(true);
        const value = JSON.parse(result.content[0].text);
        expect(value.call_meta).toMatchObject({
          call_id: expect.stringMatching(/^c_.{12}$/),
          trace_id: expect.stringMatching(/^t_.{12}$/),
          duration_ms: expect.any(Number),
        });
        if (current)
          expect(result._meta["dev.isok/call"]).toEqual(value.call_meta);
        else expect(result).not.toHaveProperty("_meta");
        if (structured)
          expect(
            tools.every((t: any) => t.outputSchema.properties.call_meta),
          ).toBe(true);
        if (path === "/mcp") {
          expect(value.total).toBe(toolCount);
          expect(value.service_instructions["tomato-novel"]).toContain(
            meta["tomato-novel"].instructions,
          );
          if (current) {
            const detail = await call("tools/call", {
              name: "search_tools",
              arguments: { tool: "files.delete_files", detail: true },
            });
            expect(detail.structuredContent).toMatchObject({
              service_instructions: { files: meta.files.instructions },
              items: [
                { annotations: { destructiveHint: true, readOnlyHint: false } },
              ],
            });
            const miss = await call("tools/call", {
              name: "search_tools",
              arguments: { service: "files", query: "不存在的工具" },
            });
            expect(miss.structuredContent.notice).toContain("files");
            const typo = await call("tools/call", {
              name: "run_code",
              arguments: { code: "return await hub.files.creat_link({})" },
            });
            expect(typo.isError).toBe(true);
            expect(typo.content[0].text).toMatch(/UNKNOWN_TOOL.*create_link/);
          }
          expect(value.next_cursor).toBe(
            value.total > value.items.length
              ? String(value.items.length)
              : null,
          );
          expect(value).not.toHaveProperty("limits");
        }
        if (structured) expect(result.structuredContent).toEqual(value);
        else expect(result).not.toHaveProperty("structuredContent");
        if (path === "/mcp") {
          const script = await call("tools/call", {
            name: "run_code",
            arguments: {
              code: "print(42);return hub.api().reduce((n,s)=>n+s.count,0)",
            },
          });
          expect(JSON.parse(script.content[0].text)).toEqual({
            call_meta: expect.objectContaining({ sub_calls: [] }),
            value: value.total,
            logs: ["42"],
          });
          expect(!!script.structuredContent).toBe(structured);
        }
      }
      const client = new Client({ name: "fixture", version: "1" });
      try {
        await client.connect(
          new StreamableHTTPClientTransport(new URL(url), {
            requestInit: { headers: auth },
            fetch: async (u, init) =>
              mf.dispatchFetch(String(u), init as any) as any,
          }),
        );
        expect(client.getServerVersion()?.name).toBeTruthy();
        expect((await client.listTools()).tools).toHaveLength(count);
        if (name)
          expect(
            (await client.callTool({ name, arguments: args }))
              .structuredContent,
          ).toBeTruthy();
      } finally {
        await client.close();
      }
      const h = { "MCP-Protocol-Version": modern, "Mcp-Method": "tools/list" };
      const p = { _meta: metadata };
      for (const method of ["tools/list", "resources/list", "prompts/list"]) {
        const headers = { ...h, "Mcp-Method": method };
        expect((await send(method, headers, p)).result.resultType).toBe(
          "complete",
        );
        for (const cursor of ["", "unknown", null, 0]) {
          expect(
            (await send(method, headers, { ...p, cursor })).error.code,
          ).toBe(-32602);
        }
      }
      expect((await send("tools/list", h, p)).result.cacheScope).toBe(
        "private",
      );
      expect(
        (await send("tools/list", {})).result.tools.at(-1),
      ).not.toHaveProperty("outputSchema");
      for (const method of [
        "ping",
        "initialize",
        "notifications/initialized",
        "unknown",
      ])
        expect(
          await send(
            method,
            { ...h, "Mcp-Method": method },
            p,
            method.startsWith("notifications/"),
          ),
        ).toMatchObject({ status: 404, error: { code: -32601 } });
      for (const headers of [
        { "Mcp-Method": "tools/list" },
        { "MCP-Protocol-Version": modern },
        { ...h, "Mcp-Method": "tools/call" },
        { ...h, "MCP-Protocol-Version": "bad" },
        { ...h, "MCP-Protocol-Version": "2025-11-25" },
      ] as Record<string, string>[])
        expect(await send("tools/list", headers, p)).toMatchObject({
          status: 400,
          error: { code: -32020 },
        });
      for (const n of [undefined, "different"])
        expect(
          await send(
            "tools/call",
            {
              ...h,
              "Mcp-Method": "tools/call",
              ...(n ? { "Mcp-Name": n } : {}),
            },
            { ...p, name, arguments: args },
          ),
        ).toMatchObject({ status: 400, error: { code: -32020 } });
      for (const _meta of [
        undefined,
        { [prefix + "protocolVersion"]: modern },
        { [prefix + "clientCapabilities"]: {} },
      ])
        expect(await send("tools/list", h, { _meta })).toMatchObject({
          status: 400,
          error: { code: -32602 },
        });
      for (const caps of [{ roots: false }, { sampling: { tools: [] } }]) {
        expect(
          await send("tools/list", h, {
            _meta: { ...metadata, [prefix + "clientCapabilities"]: caps },
          }),
        ).toMatchObject({ status: 400, error: { code: -32602 } });
      }
      for (const invalid of [null, [], false, 0, "x"]) {
        expect(
          await send(
            "tools/call",
            { ...h, "Mcp-Method": "tools/call", "Mcp-Name": name },
            { ...p, name, arguments: invalid },
          ),
        ).toMatchObject({ status: 400, error: { code: -32602 } });
      }
      expect(await send("tools/list", h, {}, true)).toMatchObject({
        status: 400,
        error: { code: -32602 },
      });
      expect(await send("tools/list", h, p, true)).toMatchObject({
        status: 400,
        error: { code: -32600 },
      });
      for (const requested of ["bad", "2030-01-01"]) {
        const future = requested !== "bad";
        expect(
          await send(
            "tools/list",
            { ...(future ? h : {}), "MCP-Protocol-Version": requested },
            future
              ? {
                  _meta: {
                    ...metadata,
                    [prefix + "protocolVersion"]: requested,
                  },
                }
              : {},
          ),
        ).toMatchObject({
          status: 400,
          error: { code: -32022, data: { requested, supported: versions } },
        });
      }
    } finally {
      await mf.dispose();
    }
  },
  30000,
);
it("workerd: stores oversized output privately for one hour and restores the envelope", async () => {
  const { mf, rpc } = await fixture();
  try {
    const call = async (name: string, args: object) =>
      ((await (await rpc("/mcp/files", {}, name, args)).json()) as any).result
        .structuredContent;
    const out = (
      (await (
        await rpc("/mcp", {}, "run_code", {
          code: "print('日志');return '中😀'.repeat(8000)",
        })
      ).json()) as any
    ).result;
    expect(out).toMatchObject({
      isError: false,
      structuredContent: { value: null, logs: [], truncated: true },
    });
    const { overflow } = out.structuredContent;
    const { file, text, next_offset } = await call("get_file", {
      file_id: overflow.file_id,
      mode: "text",
    });
    expect(next_offset).toBeNull();
    expect(JSON.parse(text)).toEqual({
      value: "中😀".repeat(8000),
      logs: ["日志"],
    });
    expect(file).toMatchObject({
      source_service: "files",
      expires_at: overflow.expires_at,
      size_bytes: overflow.total_bytes,
      mime_type: "application/json",
    });
    expect(file.expires_at - file.created_at).toBe(3600000);
    const db = await mf.getD1Database("DB");
    const id = out.structuredContent.call_meta.call_id;
    await expect
      .poll(() =>
        db
          .prepare("SELECT has_payload FROM call_logs WHERE id=?")
          .bind(id)
          .first("has_payload"),
      )
      .toBe(1);
    const pin = await rpc("/mcp", {}, "report_andon", {
      title: "超限",
      summary: "转存",
      outcome: "degraded",
      call_ids: [id],
    });
    expect(
      JSON.parse(await pin.text()).result.structuredContent.andon_id,
    ).toMatch(/^a_/);
    expect(
      (await call("get_file", { file_id: overflow.file_id })).file.expires_at,
    ).toBe(file.expires_at + 14 * 86400000);
    expect((await call("list_links", {})).items).toEqual([]);
  } finally {
    await mf.dispose();
  }
});
it("workerd: QuickJS attachment, size and execution limits", async () => {
  const { mf, rpc } = await fixture();
  try {
    const run = async (code: string) =>
      ((await (await rpc("/mcp", {}, "run_code", { code })).json()) as any)
        .result;
    for (const size of [128, 256]) {
      const response = await rpc("/mcp/files", {}, "put_file", {
        name: "size.txt",
        content: "x".repeat(size * 1024),
      });
      expect(response.status).toBe(413);
      expect(((await response.json()) as any).error.message).toContain(
        size + " KiB",
      );
    }
    const invalidPage = (
      (await (
        await rpc("/mcp", {}, "search_tools", { cursor: "" })
      ).json()) as any
    ).result;
    expect(invalidPage.isError).toBe(true);
    expect(invalidPage.structuredContent).toBeUndefined();
    expect(JSON.parse(invalidPage.content[0].text).code).toBe(
      "INVALID_ARGUMENTS",
    );
    for (const tool of ["create_link", "complete_upload"]) {
      const args = { file_id: "f_0123456789ab" };
      const res = await rpc("/mcp/files", {}, tool, args);
      const rejection = JSON.parse(
        ((await res.json()) as any).result.content[0].text,
      );
      expect(rejection.code).toBe("NOT_FOUND");
      expect(rejection.message).not.toContain("未确认");
      const code = "await hub.files." + tool + "(" + JSON.stringify(args) + ")";
      expect(
        (await run("try{" + code + "}catch(e){return e.code}")).structuredContent
          .value,
      ).toBe("NOT_FOUND");
      expect(JSON.parse((await run(code)).content[0].text).receipt).toMatchObject({
        failed: 1,
        unconfirmed: 0,
      });
    }
    const input = { encoding: "SECRET", SECRET: "PRIVATE" };
    const direct = await rpc("/mcp/files", {}, "put_file", input);
    const failure = JSON.parse(
      ((await direct.json()) as any).result.content[0].text,
    );
    const badInput = await run(
      "print('PRIVATE');await hub.files.put_file(" +
        JSON.stringify(input) +
        ")",
    );
    const detail = JSON.parse(badInput.content[0].text);
    expect(detail.message).toContain(failure.message);
    expect(detail.message).toMatch(
      /name: 应为 string.*encoding: 应为 utf8\|base64.*未知字段数: 1/,
    );
    expect(detail.receipt).not.toHaveProperty("calls");
    expect(detail).not.toHaveProperty("call_id");
    expect(detail).not.toHaveProperty("trace_id");
    expect(detail.call_meta.sub_calls).toEqual([
      {
        call_id: expect.stringMatching(/^c_/),
        duration_ms: expect.any(Number),
        seq: 1,
        tool: "files.put_file",
        code: "INVALID_ARGUMENTS",
        status: "failed",
      },
    ]);
    expect(JSON.stringify(detail)).not.toMatch(/SECRET|PRIVATE|logs/);
    const db = await mf.getD1Database("DB");
    await expect
      .poll(() =>
        db
          .prepare(
            "SELECT status,error_code FROM call_logs WHERE trace_id=? AND parent_id IS NOT NULL",
          )
          .bind(detail.call_meta.trace_id)
          .first(),
      )
      .toEqual({ status: "tool_error", error_code: "INVALID_ARGUMENTS" });
    const caught = await run(
      "try{await hub.tomato_novel.post_community({action:'add_book_review'})}catch(e){return e.message}",
    );
    expect(caught.structuredContent.value).toContain("请提供 book_id 和 text");
    expect(caught.structuredContent.failed_calls).toEqual([
      {
        seq: 1,
        tool: "tomato-novel.post_community",
        code: "INVALID_ARGUMENTS",
      },
    ]);
    const escaped = await run("return 1;//".padEnd(32768, '"'));
    expect(escaped.structuredContent.value).toBe(1);
    const big = await run(
      "try{await hub.tomato_novel.search_books({query:'BIG',limit:50})}catch(e){return [e.name,e.message,e.overflow]}",
    );
    expect(big.structuredContent.value).toEqual([
      "ToolError",
      expect.stringMatching(/search_books.*RESULT_TOO_LARGE.*128 KiB/),
      expect.objectContaining({
        file_id: expect.stringMatching(/^f_/),
        mime_type: "application/json",
      }),
    ]);
    const { file_id, total_bytes } = big.structuredContent.value[2];
    await expect.poll(()=>db.prepare("SELECT execution_status,delivery_status,overflow_state,spans_json FROM call_logs l JOIN call_payloads p ON l.id=p.call_id WHERE tool='search_books' AND overflow_files_json LIKE ?").bind("%"+file_id+"%").first()).toMatchObject({execution_status:"ok",delivery_status:"failed",overflow_state:"saved",spans_json:expect.stringContaining("tomato.do.")});
    let offset: number | null = 0,
      text = "";
    do {
      const part: any = (
        (await (
          await rpc("/mcp/files", {}, "get_file", {
            file_id,
            mode: "text",
            offset,
          })
        ).json()) as any
      ).result.structuredContent;
      text += part.text;
      offset = part.next_offset;
    } while (offset !== null);
    expect(Buffer.byteLength(text)).toBe(total_bytes);
    expect(JSON.stringify(JSON.parse(text))).toContain("测试书49");
    const uncaught = await run(
      "await hub.tomato_novel.search_books({query:'BIG',limit:50})",
    );
    expect(uncaught.isError).toBe(true);
    const error = JSON.parse(uncaught.content[0].text);
    expect(error).toMatchObject({
      code: "RESULT_TOO_LARGE",
      overflow: { file_id: expect.stringMatching(/^f_/) },
      call_meta: { sub_calls: [{ status:"succeeded", overflow_file_id: error.overflow.file_id }] },
    });

    const queued = await run(
      "const f=hub.ai.echo;return (await Promise.all([f({message:'ping'}),f({message:'ping'}),f({message:'ping'}),f({message:'ping'})])).length",
    );
    expect(queued.structuredContent.value).toBe(4);
    for (const code of [
      "while(true){}",
      "for(let i=0;i<33;i++)await hub.ai.echo({message:'ping'})",
      "const f=hub.ai.echo;await Promise.allSettled(Array.from({length:33},()=>f({message:'ping'})))",
    ]) {
      const bad = await run("try{" + code + "}catch{}return 1");
      expect(bad.isError).toBe(true);
      expect(bad.content[0].text).toMatch(/中断|上限/);
      const { receipt, call_meta } = JSON.parse(bad.content[0].text);
      if (code.startsWith("for"))
        expect(receipt).toMatchObject({
          started: 32,
          succeeded: 32,
          failed: 0,
          unconfirmed: 0,
        });
      expect(call_meta.sub_calls).toHaveLength(receipt.started);
      expect(bad).not.toHaveProperty("structuredContent");
    }
  } finally {
    await mf.dispose();
  }
}, 30000);

it("workerd: file storage, text preview, host-side image handoff and deletion", async () => {
  const { mf, rpc } = await fixture();
  try {
    const call = async (name: string, args: object) =>
      ((await (await rpc("/mcp/files", {}, name, args)).json()) as any).result
        .structuredContent;
    expect((await call("get_status", {})).limits.fetch_max_bytes).toBe(
      52428800,
    );
    const fetched = await call("fetch_file", {
      url: "https://source.example.com/large",
    });
    expect(fetched.file).toMatchObject({
      name: "download.bin",
      size_bytes: 5242881,
    });
    const partial = await rpc("/mcp", {}, "run_code", {
      code: "const {file}=await hub.files.fetch_file({url:'https://source.example.com/document'});await hub.files.create_link({file_id:file.file_id});throw Error('PRIVATE')",
    });
    const failure = JSON.parse(
      ((await partial.json()) as any).result.content[0].text,
    );
    expect(failure.call_meta.sub_calls).toMatchObject([
      {
        seq: 1,
        created_file_id: expect.stringMatching(/^f_/),
        status: "succeeded",
      },
      {
        seq: 2,
        created_link_id: expect.stringMatching(/^l_/),
        status: "succeeded",
      },
    ]);
    expect(JSON.stringify(failure)).not.toMatch(/https|PRIVATE|retry later/i);
    const { file } = await call("put_file", {
      name: "notes.txt",
      content: "中文笔记",
    });
    expect(file.file_id).toMatch(/^f_[0-9a-z]{12}$/);
    const { link } = await call("create_link", { file_id: file.file_id });
    expect(link.link_id).toMatch(/^l_[0-9a-z]{12}$/);
    expect((await call("list_links", {})).items).toContainEqual(
      expect.objectContaining({ link_id: link.link_id }),
    );
    expect(link.url).toMatch(/\/d\/[\w-]{43}$/);
    expect(await call("revoke_link", { link_id: link.link_id })).toMatchObject({
      revoked: 1,
    });
    expect(
      await call("get_file", {
        file_id: file.file_id,
        mode: "text",
        offset: 1,
        max_chars: 2,
      }),
    ).toMatchObject({ text: "文笔", next_offset: 3 });
    const result = (await (
      await rpc("/mcp", {}, "run_code", {
        code: "await hub.ai.echo({message:'ping'});return 1",
      })
    ).json()) as any;
    expect(result.result.structuredContent.value).toBe(1);
    const preview = (await (
      await rpc("/mcp", {}, "run_code", {
        code:
          "const {file}=await hub.files.put_file({name:'frame.jpg',mime_type:'image/jpeg',encoding:'base64',content:'/9j/'});" +
          "const raw=await hub.raw.files.get_file({file_id:file.file_id,mode:'image'});" +
          "return [raw.structuredContent.file,raw.structuredContent.file]",
      })
    ).json()) as any;
    expect(preview.result.structuredContent.value).toMatchObject([
      { kind: "image", content_index: 1 },
      { kind: "image", content_index: 1 },
    ]);
    expect(preview.result.content[1]).toEqual({
      type: "image",
      mimeType: "image/jpeg",
      data: "/9j/",
    });
    expect(preview.result.content).toHaveLength(2);
    const images:string[]=[];
    for(let i=0;i<17;i++){
      const saved=await call("put_file",{name:"frame-"+i+".jpg",mime_type:"image/jpeg",encoding:"base64",content:"/9j/"});
      images.push(saved.file.file_id);
    }
    const reloaded=await rpc("/mcp",{},"run_code",{code:"let first;for(const id of "+JSON.stringify(images)+"){const {file}=await hub.files.get_file({file_id:id,mode:'image'});first??=file}return first"});
    expect(JSON.parse(await reloaded.text()).result.content[1]?.data).toBe("/9j/");
    const usage=await mf.getD1Database("DB");
    await expect.poll(()=>usage.prepare("SELECT json_extract(meta_json,'$.resources.read_bytes') AS bytes FROM call_logs WHERE trace_id=? AND parent_id IS NULL").bind(reloaded.headers.get("X-Trace-Id")).first()).toMatchObject({bytes:3});
    expect(await usage.prepare("SELECT count(*) FROM usage_events").first("count(*)")).toBe(0);
    const large = (await (
      await rpc("/mcp", {}, "run_code", {
        code: "const {file}=await hub.files.put_file({name:'notes.md',content:'a'.repeat(65536)});return await hub.files.update_file({file_id:file.file_id,append_text:'b'.repeat(65536)})",
      })
    ).json()) as any;
    expect(large.result.structuredContent.value.file.size_bytes).toBe(131072);
    const tooBig=await rpc("/mcp",{},"run_code",{code:"await hub.files.put_file({name:'written.txt',content:'ok'});return 'a'.repeat(40000)"});
    expect(JSON.parse(await tooBig.text()).result.isError).toBe(true);
    const db=await mf.getD1Database("DB");
    await expect.poll(()=>db.prepare("SELECT execution_status,delivery_status,write_effect FROM call_logs WHERE trace_id=? AND parent_id IS NULL").bind(tooBig.headers.get("X-Trace-Id")).first()).toEqual({execution_status:"ok",delivery_status:"failed",write_effect:"applied"});
    expect(
      await call("delete_files", { file_ids: [file.file_id] }),
    ).toMatchObject({ deleted_count: 1 });
  } finally {
    await mf.dispose();
  }
});
it("workerd: files rejects caller-supplied source services", async () => {
  const { mf, rpc } = await fixture();
  try {
    const res = await rpc("/mcp/files", {}, "put_file", {
      name: "test.png",
      content: "abc",
      source_service: "ai",
    });
    expect(((await res.json()) as any).result.content[0].text).toContain(
      "INVALID_ARGUMENTS",
    );
  } finally {
    await mf.dispose();
  }
});
