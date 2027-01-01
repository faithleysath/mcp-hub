import { expect, it } from "vitest";
import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fixture } from "./db";
import { recorder } from "../../gateway/logs";
import type { Env } from "../../gateway/env";
import { TomatoProtocolEngine } from "../../servers/tomato-novel/protocol/engine";
import { makeDeviceProfile } from "../../servers/tomato-novel/protocol/device";
import { trRes } from "../support/tomato-device";
import { pack } from "../../gateway/observability/gzip";
import {
  buildCloseSql,
  buildEvidenceSql,
  buildListSql,
  buildReopenSql,
  buildWranglerArgs,
  buildWranglerEnv,
  parseArgs,
  parseD1Json,
  runAndon,
  sqlLiteral,
} from "../../scripts/andon";

it("parses CLI arguments and enforces real schema statuses and /tmp export", () => {
  expect(parseArgs(["list"])).toEqual({
    kind: "list",
    local: false,
    status: "open",
    limit: 20,
  });
  expect(
    parseArgs(["list", "--status", "investigating", "--limit", "5", "--local"]),
  ).toEqual({
    kind: "list",
    local: true,
    status: "investigating",
    limit: 5,
  });
  expect(
    parseArgs([
      "close",
      "a_261231_abcd",
      "--status",
      "resolved",
      "--commit",
      "8c7a044",
      "--note",
      "fixed",
      "--resolved-version",
      "ver-1",
    ]),
  ).toEqual({
    kind: "close",
    local: false,
    id: "a_261231_abcd",
    status: "resolved",
    commit: "8c7a044",
    note: "fixed",
    resolvedVersion: "ver-1",
  });
  expect(
    parseArgs([
      "close",
      "a_261231_abcd",
      "--status",
      "duplicate",
      "--duplicate-of",
      "a_261231_efgh",
    ]),
  ).toMatchObject({
    kind: "close",
    status: "duplicate",
    duplicateOf: "a_261231_efgh",
  });
  expect(parseArgs(["reopen", "a_261231_abcd", "--note=regressed"])).toEqual({
    kind: "reopen",
    local: false,
    id: "a_261231_abcd",
    note: "regressed",
  });

  const reject = (argv: string[]) =>
    expect(() => parseArgs(argv)).toThrow(/andon\/invalid/);
  reject([]);
  reject(["delete", "a_1"]);
  reject(["list", "--status", "triaged"]);
  reject(["list", "--status", "wontfix"]);
  reject(["list", "--limit", "0"]);
  reject(["list", "--limit", "501"]);
  reject(["list", "extra"]);
  reject(["show", "a_1; DROP TABLE andon_reports;--"]);
  reject(["show", "a_1", "--export", "/andon-outside.md"]);
  reject(["show", "a_1", "--export", "/tmp/not-markdown.txt"]);
  reject(["close", "a_1", "--status", "wontfix"]);
  reject(["close", "a_1", "--status", "resolved"]);
  reject(["close", "a_1", "--status", "resolved", "--commit", "8c7a044"]);
  reject([
    "close",
    "a_1",
    "--status",
    "resolved",
    "--resolved-version",
    "ver-1",
    "--commit",
    "not-a-sha",
  ]);
  reject(["close", "a_1", "--status", "duplicate", "--duplicate-of", "a_1"]);
  reject(["close", "a_1", "--status", "closed", "--duplicate-of", "a_2"]);
  reject(["reopen", "a_1", "--status", "open"]);

  const dir = mkdtempSync("/tmp/andon-link-");
  try {
    const link = join(dir, "escape.md");
    symlinkSync("/etc/hosts", link);
    expect(
      parseArgs(["show", "a_1", "--export", join(dir, "valid.md")]),
    ).toMatchObject({
      kind: "show",
      exportPath: join(realpathSync(dir), "valid.md"),
    });
    reject(["show", "a_1", "--export", link]);
    const localTarget = join(dir, "target.md");
    const localLink = join(dir, "local-link.md");
    writeFileSync(localTarget, "keep", "utf8");
    symlinkSync(localTarget, localLink);
    reject(["show", "a_1", "--export", localLink]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("builds safe SQL literals and wrangler CLI invocations", () => {
  expect(sqlLiteral("")).toBe("''");
  const tricky = 'O\'Brien; DROP TABLE andon_reports;--\n中文\t"quote"';
  const literal = sqlLiteral(tricky);
  expect(literal).toMatch(/^CAST\(X'[0-9A-F]+' AS TEXT\)$/);
  expect(literal).not.toContain("O'Brien");
  expect(literal).not.toContain("DROP");
  expect(() => sqlLiteral("bad\0text")).toThrow(/NUL/);

  expect(buildWranglerArgs("SELECT 1;", false)).toEqual([
    "d1",
    "execute",
    "mcp-hub-solo",
    "--remote",
    "--json",
    "--config",
    "gateway/wrangler.jsonc",
    "--env-file",
    "/dev/null",
    "--command",
    "SELECT 1;",
  ]);
  expect(buildWranglerArgs("SELECT 1;", true)).toContain("--local");
  expect(buildWranglerArgs("SELECT 1;", true)).toEqual(
    expect.arrayContaining(["--env-file", "/dev/null"]),
  );
  expect(
    buildWranglerEnv({
      PATH: "/usr/bin",
      WRANGLER_SEND_METRICS: "true",
      WRANGLER_WRITE_LOGS: "true",
    }),
  ).toEqual({
    PATH: "/usr/bin",
    WRANGLER_SEND_METRICS: "false",
    WRANGLER_WRITE_LOGS: "false",
  });
  expect(buildListSql("all", 999)).toContain("LIMIT 500");
  expect(buildEvidenceSql("a_261231_abcd")).toContain("hex(e.args_gz)");
  expect(() =>
    buildCloseSql(
      {
        kind: "close",
        local: true,
        id: "a_261231_abcd",
        status: "resolved",
        note: tricky,
      },
      1700000000000,
    ),
  ).toThrow(/resolved-version/);
  expect(
    buildCloseSql(
      {
        kind: "close",
        local: true,
        id: "a_261231_abcd",
        status: "resolved",
        resolvedVersion: "ver-2",
        note: tricky,
      },
      1700000000000,
    ),
  ).toContain("resolved_at=1700000000000");
  expect(
    buildReopenSql(
      { kind: "reopen", local: true, id: "a_261231_abcd" },
      1700000001000,
    ),
  ).toContain("resolved_at=NULL,resolved_version=NULL");

  expect(parseD1Json('[{"success":true,"results":[{"id":"a_1"}]}]')).toEqual([
    { id: "a_1" },
  ]);
  expect(() => parseD1Json('[{"success":false,"error":"boom"}]')).toThrow(
    /boom/,
  );
});

it("retains only structural and semantic drift after successful recovery through the private recorder", async () => {
  const { db, DB } = fixture();
  const pending: Promise<unknown>[] = [];
  const ctx = {
    waitUntil: (p: Promise<unknown>) => pending.push(p),
  } as unknown as ExecutionContext;
  const device = {
    ...makeDeviceProfile(),
    device_id: "1",
    install_id: "2",
    keyBytes: new Uint8Array(16),
    keyver: 1,
  };
  const ids: string[] = [];
  try {
    for (const scenario of ["shape", "semantic", "refusal", "empty", "throw"]) {
      const log = recorder({ DB } as Env, ctx, "/mcp", scenario);
      const call = log.begin(
        "tomato-novel",
        "get_book",
        {},
        { id: "g", kind: "oauth", label: "test" },
      );
      ids.push(call.call_id);
      const fallback = {
        code: 0,
        data: { item_list: [{ id: 9, item_title: "chapter" }] },
      };
      const replies =
        scenario === "semantic"
          ? [
              { code: 0, data: [{ item_id: 3, summary: "wrong chapter" }] },
              {
                code: 0,
                data: { item_data_list: [{ item_id: 9, title: "chapter" }] },
              },
            ]
          : scenario === "empty"
            ? [{ code: 0, data: { item_data_list: [] } }]
            : [
                scenario === "refusal"
                  ? { code: 110001 }
                  : { code: 0, data: {} },
                fallback,
              ];
      let observed = 0;
      const { pub } = new TomatoProtocolEngine(
        {
          transport: {
            async send() {
              return trRes(200, JSON.stringify(replies.shift()));
            },
          },
          getDevice: async () => device,
          getUserSession: async () => ({
            status: "unbound",
            jar: {},
            epoch: 1,
          }),
          saveUserJar: async () => {},
          observe(event) {
            observed++;
            if (scenario === "throw") throw Error("observer");
            call.telemetry.observe(event);
          },
        },
        AbortSignal.timeout(5000),
      );
      if (scenario === "semantic")
        await expect(pub.summaries("7", ["9"])).rejects.toThrow();
      const result = await pub.directory("7");
      expect(result.items.map((i) => i.item_id)).toEqual(
        scenario === "empty" ? [] : ["9"],
      );
      if (["shape", "throw", "refusal"].includes(scenario))
        expect(result.viaFallback).toBe(true);
      if (scenario === "throw") expect(observed).toBe(1);
      if (scenario === "semantic")
        expect(call.telemetry.details.drift).toEqual([
          { endpoint: "API-092", outcome: "semantic" },
        ]);
      call.commit(Response.json(result), 0, 0, undefined, false, result);
      await Promise.all(pending.splice(0));
    }
    db.exec("PRAGMA query_only=ON");
    expect(
      db.prepare("SELECT count(*) n FROM call_logs WHERE status='ok'").get()?.n,
    ).toBe(5);
    const { output } = await runAndon(
      parseArgs(["friction", "--local"]),
      (sql, local) => {
        expect(local).toBe(true);
        return db.prepare(sql).all() as Record<string, unknown>[];
      },
    );
    expect(JSON.parse(output).hints).toEqual([
      {
        signal: "contract_drift",
        endpoint: "API-089",
        count: 1,
        call_ids: [ids[0]],
      },
      {
        signal: "contract_drift",
        endpoint: "API-092",
        count: 1,
        call_ids: [ids[1]],
      },
    ]);
  } finally {
    db.close();
  }
});

it("derives private friction hints in read-only mode without flagging ordinary pages or a single typo", async () => {
  const { db } = fixture();
  let seq = 0;
  const add = async (
    id: string,
    args: object = {},
    file = "",
    error = "",
    parent: string | null = null,
    ms = 10,
    read = 0,
  ) => {
    const n = ++seq;
    const tool = "file_id" in args ? "get_file" : "echo";
    db.prepare(
      `INSERT INTO call_logs(id,seq,parent_id,trace_id,service,tool,endpoint,auth_kind,credential_id,auth_label,status,http_status,error_code,duration_ms,req_bytes,res_bytes,created_at,d1_rows_read,delivery_status)
 VALUES(?,?,?,'t',?,?,'/mcp','oauth','g','test',?,200,?,?,0,0,?,?,'ok')`,
    ).run(
      id,
      n,
      parent,
      tool === "echo" ? "ai" : "files",
      tool,
      error ? "error" : "ok",
      error || null,
      ms,
      n * 100,
      read,
    );
    const packed = await pack(JSON.stringify(args));
    const spans = [
      { stage: "adapter", offset_ms: 0, duration_ms: ms },
      { stage: "tomato.http.public", offset_ms: 0, duration_ms: 10 },
    ];
    db.prepare(
      "INSERT INTO call_payloads(call_id,seq,args_gz,spans_json,overflow_files_json,sizes_json,stored_bytes,created_at) VALUES(?,?,?,?,?,'{}',1,1)",
    ).run(
      id,
      n,
      new Uint8Array(packed.blob),
      JSON.stringify(spans),
      JSON.stringify(file ? [file] : []),
    );
  };
  await add("once", { offset: 0 }, "private_file");
  await add("p1", { offset: 1 });
  await add("p2", { offset: 2 });
  await add("typo", { file_id: "private_file" }, "", "INVALID_ARGUMENTS");
  await add("abandon", { offset: 4 }, "private_other");
  await add("retry1", { offset: 4 });
  await add("retry2", { offset: 4 });
  await add("spill", { offset: 6 }, "private_failed");
  await add("read", { file_id: "private_failed" }, "", "TIMEOUT");
  await add("parent", {}, "", "REQUEST_FAILED");
  await add("child", {}, "", "", "parent", 6000, 40000);
  db.exec("PRAGMA query_only=ON");
  const { output } = await runAndon(
    parseArgs(["friction", "--local"]),
    (sql) => db.prepare(sql).all() as Record<string, unknown>[],
  );
  expect(output).not.toMatch(/private_|once|typo|p1|p2/);
  expect(JSON.parse(output).notice).toMatch(/\S/);
  expect(
    JSON.parse(output)
      .hints.map((h: { signal: string }) => h.signal)
      .sort(),
  ).toEqual([
    "child_ok_parent_failed",
    "d1_rows_read",
    "overflow_possible_abandonment",
    "overflow_read_failed",
    "overflow_repeated_fetch",
    "unexplained_ms",
  ]);
  expect(db.prepare("SELECT COUNT(*) AS n FROM andon_reports").get()?.n).toBe(
    0,
  );
  db.close();
});

it.each([true, false])(
  "aggregates only leaf costs and bounded private diagnostics (trigger=%s)",
  async (trigger) => {
    const { db } = fixture();
    const marker = "MUSIC_U=sentinel Bearer sentinel";
    const log =
      db.prepare(`INSERT INTO call_logs(id,seq,parent_id,trace_id,service,tool,endpoint,auth_kind,credential_id,auth_label,status,http_status,duration_ms,req_bytes,res_bytes,created_at,d1_rows_read,delivery_status,flags,upstream_code,meta_json)
  VALUES(?,?,?,'t','tomato-novel',?,'/mcp','oauth','g','test','ok',200,10,0,?,?,?,'ok',?,?,?)`);
    const payload = db.prepare(
      "INSERT INTO call_payloads(call_id,seq,spans_json,overflow_files_json,sizes_json,stored_bytes,created_at) VALUES(?,?,?,'[]','{}',1,1)",
    );
    let seq = 0;
    for (let i = 0; i < 3; i++) {
      const active = trigger || i < 2;
      for (const parent of [true, false]) {
        const id = (parent ? "root" : "leaf") + i;
        const drift = [
          { endpoint: marker, outcome: "shape" },
          {
            endpoint: "API-089",
            outcome: trigger ? "shape" : "rejected",
            [marker]: marker,
          },
        ];
        log.run(
          id,
          ++seq,
          parent ? null : "root" + i,
          marker,
          0,
          i * 1000,
          trigger ? 4000 : 2000,
          active ? 8 : 0,
          active ? "110001" : "301",
          JSON.stringify({ drift }),
        );
        payload.run(
          id,
          seq,
          JSON.stringify(active ? [{ stage: "tomato.device.register" }] : []),
        );
      }
      log.run(
        "page" + i,
        ++seq,
        null,
        "page",
        active ? 125000 : 100,
        i * 1000,
        0,
        0,
        null,
        "{}",
      );
      log.run(
        "slow" + i,
        ++seq,
        null,
        "slow",
        0,
        500000 + i * 300001,
        4000,
        0,
        "-460",
        "{}",
      );
    }
    db.exec("PRAGMA query_only=ON");
    const { output } = await runAndon(
      parseArgs(["friction", "--local"]),
      (sql, local) => {
        expect(local).toBe(true);
        return db.prepare(sql).all() as Record<string, unknown>[];
      },
    );
    db.close();
    expect(output).not.toMatch(/sentinel|MUSIC_U|root|110001|slow/);
    const hints = JSON.parse(output).hints;
    if (!trigger) return expect(hints).toEqual([]);
    const leaves = ["leaf0", "leaf1", "leaf2"];
    expect(hints).toHaveLength(6);
    expect(hints).toEqual(
      expect.arrayContaining([
        ...["do_cold_register", "degraded_spike", "upstream_code_cluster"].map(
          (signal) => ({ signal, count: 3, call_ids: leaves }),
        ),
        {
          signal: "contract_drift",
          endpoint: "API-089",
          count: 3,
          call_ids: leaves,
        },
        {
          signal: "pagination_thrash",
          confidence: "possible",
          count: 3,
          value: 12000,
          call_ids: leaves,
        },
        {
          signal: "pagination_thrash",
          confidence: "possible",
          count: 3,
          value: 0,
          call_ids: ["page0", "page1", "page2"],
        },
      ]),
    );
  },
);

it("keeps the largest pagination read despite later cheap and zero-read calls", async () => {
  const { friction } = await import("../../gateway/observability/friction");
  const rows = [9000, 1000, 500, 2, 1, 1, 0, 0, 0, 0, 0].map(
    (d1_rows_read, i) => ({
      id: "page" + i,
      service: "tomato-novel",
      tool: "get_directory",
      created_at: i * 1000,
      d1_rows_read,
    }),
  );
  const { hints } = await friction(rows);
  expect(hints).toEqual([
    expect.objectContaining({
      signal: "pagination_thrash",
      call_ids: expect.arrayContaining(["page0", "page1", "page2"]),
    }),
  ]);
});

it("links root-only spills to child ranges and distinguishes text recovery from metadata", async () => {
  const { db, DB } = fixture();
  const { payload } = await import("../../gateway/observability/payload");
  const { Telemetry } = await import("../../gateway/observability/telemetry");
  let seq = 0;
  async function record(
    id: string,
    args: object,
    parent: string | null = null,
    file = "",
    stage = "",
  ) {
    const tool =
      "code" in args ? "run_code" : "file_id" in args ? "get_file" : "echo";
    const service =
      tool === "run_code" ? "hub" : tool === "get_file" ? "files" : "ai";
    const n = ++seq;
    db.prepare(
      `INSERT INTO call_logs(id,seq,parent_id,trace_id,service,tool,endpoint,auth_kind,credential_id,auth_label,status,http_status,error_code,duration_ms,req_bytes,res_bytes,created_at,failure_stage,delivery_status,overflow_state)
 VALUES(?,?,?,?,?,?,'/mcp','oauth','g','test',?,200,?,10,0,0,?,?,?,?)`,
    ).run(
      id,
      n,
      parent,
      parent ?? id,
      service,
      tool,
      stage ? "error" : "ok",
      stage === "timeout" ? "TIMEOUT" : stage ? "INVALID_ARGUMENTS" : null,
      n * 100,
      stage || null,
      file ? "overflow" : "ok",
      file ? "saved" : "none",
    );
    const t = new Telemetry();
    if (file) t.overflow.push(file);
    await (
      await payload(
        DB,
        id,
        t,
        args,
        undefined,
        undefined,
        n * 100,
        tool === "run_code",
      )
    ).run();
  }
  async function page(id: string, offset: number, file = "") {
    await record(
      id,
      { code: "return " + JSON.stringify("private_script_" + id) },
      null,
      file,
    );
    await record(id + "-child", { offset }, id);
  }
  await page("once", 0, "private_page");
  await page("next", 1);
  await page("last", 2);
  await page("repeat", 3, "private_repeated");
  await page("again", 3);
  await page("twice", 3);
  await record(
    "script",
    { code: "return 'private_constant'" },
    null,
    "private_script",
  );
  await record("script2", { code: "return 'private_constant'" });
  await record("script3", { code: "return 'private_constant'" });
  for (const name of ["failed", "recovered"]) {
    const file_id = "private_" + name;
    await page(name, name === "failed" ? 4 : 5, file_id);
    await record(name + "-head", { file_id, mode: "text", offset: 0 });
    await record(
      name + "-tail",
      { file_id, mode: "text", offset: 50 },
      null,
      "",
      "timeout",
    );
    await record(name + "-meta", { file_id, mode: "meta" });
    if (name === "recovered")
      await record("retry", { file_id, mode: "text", offset: 50 });
  }
  for (const stage of ["runtime_parse", "child_validation", "compile", ""]) {
    const id = stage || "complete";
    await record(id, { code: "return 1" }, null, "", stage);
    await record(id + "-read", { file_id: "private_input", mode: "text" }, id);
    if (stage === "child_validation")
      await record("invalid", {}, id, "", "validation");
  }
  db.exec("PRAGMA query_only=ON");
  const { output } = await runAndon(
    parseArgs(["friction", "--local"]),
    (sql) => db.prepare(sql).all() as Record<string, unknown>[],
  );
  expect(output).not.toContain("private_");
  const { hints } = JSON.parse(output);
  expect(hints).toEqual([
    {
      signal: "overflow_repeated_fetch",
      call_ids: ["repeat", "again", "twice"],
    },
    {
      signal: "overflow_possible_abandonment",
      call_ids: ["repeat", "again", "twice"],
    },
    {
      signal: "overflow_repeated_fetch",
      call_ids: ["script", "script2", "script3"],
    },
    {
      signal: "overflow_possible_abandonment",
      call_ids: ["script", "script2", "script3"],
    },
    { signal: "overflow_read_failed", call_ids: ["failed", "failed-tail"] },
    {
      signal: "child_ok_parent_failed",
      call_ids: ["runtime_parse", "runtime_parse-read"],
    },
  ]);
  db.close();
});

it("lists, shows decompressed evidence with failure/workaround diff, exports to /tmp, closes and reopens against real schema", async () => {
  const { db } = fixture();
  const runner = (sqlText: string) =>
    db.prepare(sqlText).all() as Record<string, unknown>[];

  const now = 1700000000000;
  const note = "O'Brien; DROP TABLE andon_reports;--\n已核实";
  const failArgs = await pack(JSON.stringify({ q: "boom's input" }));
  const failErr = await pack(JSON.stringify({ code: "UPSTREAM_500" }));
  const okArgs = await pack(JSON.stringify({ q: "safe input" }));
  const okResult = await pack(JSON.stringify({ ok: true }));

  db.prepare(
    `INSERT INTO call_logs(id,trace_id,service,tool,endpoint,auth_kind,credential_id,auth_label,status,http_status,error_code,error_fingerprint,duration_ms,req_bytes,res_bytes,created_at,regression_of)
     VALUES ('c_reg','t_reg','ai','echo','/mcp/ai','oauth','g_1','lab','error',500,'UPSTREAM_500','fp_1',20,10,10,?, 'a_261231_0001')`,
  ).run(now + 5000);
  db.prepare(
    `INSERT INTO andon_reports(id,title,summary,outcome,tags_json,call_ids_json,workaround_call_ids_json,trace_ids_json,endpoint,credential_id,auth_label,build_version,mcp_version,services_json,tools_json,overflow_files_json,error_fingerprint,dedupe_key,created_at,updated_at)
     VALUES ('a_261231_0001','标题','摘要','worked_around','["t"]','["c_fail"]','["c_ok"]','["t_fail","t_ok"]','/mcp','g_1','lab','v1','2025-11-25','["ai"]','["echo"]','[]','fp_1','dk_1',?,?)`,
  ).run(now, now);
  const insertEv = db.prepare(
    `INSERT INTO andon_evidence(andon_id,call_id,endpoint,trace_id,log_json,events_json,args_gz,error_detail_gz,result_gz,spans_json,overflow_files_json,sizes_json,stored_bytes)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  );
  insertEv.run(
    "a_261231_0001",
    "c_fail",
    "/mcp/ai",
    "t_fail",
    JSON.stringify({
      id: "c_fail",
      seq: 1,
      service: "ai",
      tool: "echo",
      status: "error",
      error_code: "UPSTREAM_500",
      failure_stage: "upstream",
      duration_ms: 120,
      write_effect: "none",
      delivery_status: "error",
    }),
    "[]",
    new Uint8Array(failArgs.blob),
    new Uint8Array(failErr.blob),
    null,
    "[]",
    "[]",
    "{}",
    failArgs.blob.byteLength + failErr.blob.byteLength,
  );
  insertEv.run(
    "a_261231_0001",
    "c_ok",
    "/mcp/ai",
    "t_ok",
    JSON.stringify({
      id: "c_ok",
      seq: 2,
      service: "ai",
      tool: "echo",
      status: "ok",
      error_code: null,
      failure_stage: null,
      duration_ms: 15,
      write_effect: "none",
      delivery_status: "ok",
    }),
    "[]",
    new Uint8Array(okArgs.blob),
    null,
    new Uint8Array(okResult.blob),
    "[]",
    "[]",
    "{}",
    okArgs.blob.byteLength + okResult.blob.byteLength,
  );

  const listOut = await runAndon(parseArgs(["list", "--local"]), runner, now);
  expect(JSON.parse(listOut.output)).toHaveLength(1);

  const dir = mkdtempSync("/tmp/andon-export-");
  try {
    const outPath = join(dir, "bundle.md");
    const showOut = await runAndon(
      parseArgs(["show", "a_261231_0001", "--local", "--export", outPath]),
      runner,
      now,
    );
    expect(showOut.exported).toBeTruthy();
    expect(statSync(showOut.exported!).mode & 0o777).toBe(0o600);
    const md = readFileSync(showOut.exported!, "utf8");
    expect(md).toContain("UPSTREAM_500");
    expect(md).toContain("boom's input");
    expect(md).toContain("safe input");
    expect(md).toContain("c_reg");
    expect(md).toContain("call_logs=已轮转");
    expect(md).toContain("### 仅失败路径出现");
    expect(md).toContain("### 仅绕路路径出现");
    await expect(
      runAndon(
        parseArgs(["show", "a_261231_0001", "--local", "--export", outPath]),
        runner,
        now,
      ),
    ).rejects.toThrow(/已存在/);
    expect(readFileSync(outPath, "utf8")).toBe(md);
    const symPath = join(dir, "preexisting-link.md");
    symlinkSync(outPath, symPath);
    expect(() =>
      parseArgs(["show", "a_261231_0001", "--local", "--export", symPath]),
    ).toThrow(/符号链接/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  const closed = await runAndon(
    parseArgs([
      "close",
      "a_261231_0001",
      "--status",
      "resolved",
      "--commit",
      "8c7a044",
      "--resolved-version",
      "v2",
      "--note",
      note,
      "--local",
    ]),
    runner,
    now + 1000,
  );
  expect(JSON.parse(closed.output)).toMatchObject({
    id: "a_261231_0001",
    status: "resolved",
    fix_commit: "8c7a044",
    resolved_version: "v2",
    resolution_note: note,
    resolved_at: now + 1000,
  });

  const matchRegression = (buildVersion: string, ts: number) =>
    db
      .prepare(
        `SELECT r.id FROM andon_reports r
         WHERE r.error_fingerprint='fp_1' AND r.status='resolved'
           AND r.resolved_version<>? AND r.resolved_at<?
         ORDER BY r.resolved_at DESC LIMIT 1`,
      )
      .get(buildVersion, ts) as { id: string } | undefined;
  expect(matchRegression("v2", now + 2000)).toBeUndefined();
  expect(matchRegression("v3", now + 2000)).toEqual({ id: "a_261231_0001" });

  const reopened = await runAndon(
    parseArgs(["reopen", "a_261231_0001", "--local"]),
    runner,
    now + 2000,
  );
  expect(JSON.parse(reopened.output)).toMatchObject({
    id: "a_261231_0001",
    status: "open",
    resolved_at: null,
    resolved_version: null,
    duplicate_of: null,
    resolution_note: note,
  });

  await expect(
    runAndon(parseArgs(["close", "a_missing", "--status", "closed"]), runner),
  ).rejects.toThrow(/未找到安灯/);
  db.close();
});
