import { expect, it } from "vitest";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fixture } from "../unit/db";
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
  reject(["show", "a_1", "--export", "./leak.md"]);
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
    symlinkSync(join(process.cwd(), "AGENTS.md"), link);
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
