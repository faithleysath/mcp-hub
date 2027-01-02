import { directInstructions } from "../../shared/wire-catalog";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { it, expect, vi, afterEach } from "vitest";
import { readFileSync } from "node:fs";
vi.mock("../../gateway/codemode/wasm", () => ({
  default: Reflect.construct(WebAssembly.Module, [
    readFileSync(
      "node_modules/@jitl/quickjs-wasmfile-release-sync/dist/emscripten-module.wasm",
    ),
  ]),
}));
import { randomBytes, createCipheriv, hkdfSync } from "node:crypto";
import { accountSchemas } from "../../servers/netease-music/account/workflow";
import {
  tomatoAccounts,
  userSessionPorts,
} from "../../gateway/adapters/tomato-account";
import { loadBuiltSite } from "../../scripts/build";
import { fixture, auth } from "../unit/db";
import gateway, { type Env } from "../../gateway/router";
import { sha256Hex, s256 } from "../../shared/crypto";
import {
  createAppAccountPort,
  upstreamVault,
} from "../../gateway/policy/app-accounts";
import {
  blocked,
  credentials,
  lookup,
  secrets,
  slugSchema,
  snapshot,
} from "../../gateway/upstreams/model";
import {
  current,
  begin,
  complete,
  clientDocument,
  discover,
} from "../../gateway/upstreams/oauth";
import { endpoint, custom, outbound } from "../../gateway/upstreams/network";
import { call, probe, sync } from "../../gateway/upstreams/transport";
import { signature } from "../../gateway/codemode/schema-render";
import { valid, validationProblem } from "../../gateway/upstreams/schema";
import {
  schedule,
  preflight,
  today,
  expireReviews,
} from "../../gateway/upstreams/review";
import { runtimeCatalog } from "../../gateway/mcp/runtime";
import { scope } from "../../gateway/mcp/scope";
import { search } from "../../gateway/codemode";
const origin = "https://mcp.isok.dev",
  url = "https://tools.example.com/mcp",
  issuer = "https://auth.example.com";
const approved = {
  verdict: "approve",
  risk_level: "low",
  summary: "通过",
  findings: [],
};
const data = {
  serverInfo: { name: "demo", version: "1" },
  instructions: "测试",
  tools: [
    {
      name: "lookup",
      description: "查找页面",
      inputSchema: {
        type: "object",
        required: ["key"],
        properties: { key: { type: "string" } },
      },
    },
  ],
};
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
function setup(master = randomBytes(32)) {
  const { db, DB } = fixture();
  const run = vi.fn(
    async (
      _model: string,
      _options: { messages: { content: string }[] },
    ): Promise<{ response: unknown; usage?: { total_tokens: number } }> => ({
      response: approved,
      usage: { total_tokens: 37 },
    }),
  );
  const env = {
    DB,
    AI: { run },
    CREDENTIAL_ENC_KEY: master.toString("base64"),
    ASSETS: {
      fetch: async () =>
        new Response("public shell", { headers: { "Set-Cookie": "fixture" } }),
    },
    AUTH_PERIMETER: { limit: async () => ({ success: true }) },
  } as unknown as Env;
  const jobs: Promise<unknown>[] = [];
  const ctx = {
    waitUntil: (p: Promise<unknown>) => jobs.push(p),
  } as unknown as ExecutionContext;
  const drain = async () => {
    while (jobs.length) await Promise.all(jobs.splice(0));
  };
  const row = async () => (await lookup(DB, "demo"))!;
  const seed = () =>
    db
      .prepare(
        "INSERT INTO upstreams(id,slug,name,endpoint_url,auth_kind,auth_status,created_at) VALUES('first','demo','demo',?,'none','ready',0)",
      )
      .run(url);
  const send = (path: string, init: RequestInit = {}) =>
    gateway.fetch(new Request(origin + path, init), env, ctx);
  return { db, DB, env, ctx, run, drain, row, seed, send };
}
it.each(["tomato-novel", "netease-music"] as const)(
  "reads stored v1 %s credentials without rewriting them",
  async (slug) => {
    const master = randomBytes(32);
    const { db, env } = setup(master);
    const domain = JSON.stringify(["mcp-hub/app", slug, "credentials", 1]);
    const key = Buffer.from(
      hkdfSync("sha256", master, "mcp-hub/app", domain, 32),
    );
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(Buffer.from(JSON.stringify([domain, 4, "42"])));
    const value =
      slug === "tomato-novel"
        ? { sessionid: "example" }
        : { MUSIC_U: "example" };
    const enc =
      "1." +
      Buffer.concat([
        iv,
        cipher.update(JSON.stringify(value)),
        cipher.final(),
        cipher.getAuthTag(),
      ]).toString("base64");
    db.prepare(
      "INSERT INTO app_accounts(slug,binding_epoch,account_id,auth_method,session_status,credentials_enc,updated_at) VALUES(?,4,'42','cookie','active',?,0)",
    ).run(slug, enc);
    if (slug === "tomato-novel") {
      const port = tomatoAccounts(env),
        binding = await port.binding();
      const open = vi.fn(binding.open);
      const session = userSessionPorts(port, binding.epoch, open);
      for (let i = 0; i < 3; i++)
        expect((await session.getUserSession()).jar).toEqual(value);
      expect(open).toHaveBeenCalledOnce();
    } else {
      const port = createAppAccountPort(env, slug, accountSchemas);
      expect((await port.current())?.credentials).toEqual(value);
    }
    expect(
      db.prepare("SELECT credentials_enc FROM app_accounts").get()
        ?.credentials_enc === enc,
    ).toBe(true);
  },
);
it("isolates upstream secrets from account, other row, purpose and epoch", async () => {
  const { env, db } = setup();
  const app = createAppAccountPort(env, "tomato-novel", {
    credentials: secrets,
    qr: secrets,
  });
  const value = { bearer: "synthetic" };
  await app.connectCookie(async () => ({
    credentials: value,
    account_id: "owner",
    display_name: null,
  }));
  const encrypted = db
    .prepare("SELECT credentials_enc FROM app_accounts")
    .get()!.credentials_enc as string;
  const vault = upstreamVault(env, "tomato-novel", secrets);
  expect(() => vault.open(encrypted, 1, "owner")).toThrow();
  const sealed = vault.seal(value, 1);
  expect(vault.open(sealed, 1)).toEqual(value);
  expect(() => vault.open(sealed, 2)).toThrow();
  expect(() => upstreamVault(env, "other", secrets).open(sealed, 1)).toThrow();
  expect(() =>
    upstreamVault(env, "tomato-novel", secrets, "flow").open(sealed, 1),
  ).toThrow();
});
it("validates public endpoints and every redirect without forwarding controlled headers", async () => {
  for (const raw of [
    "http://example.com",
    "https://127.0.0.1",
    "https://[::1]",
    "https://isok.dev",
    origin,
    "https://a.isok.dev",
    "https://host.internal",
    "https://user@example.com",
  ])
    expect(() => endpoint(raw)).toThrow();
  for (const key of [
    "Host",
    "mcp-protocol-version",
    "MCP-Session-Id",
    "Origin",
    "CF-Connecting-IP",
    "Connection",
    "Cookie",
  ])
    expect(() => custom({ [key]: "x" })).toThrow();
  expect(() => custom({ Test: "a" }, { test: "b" })).toThrow();
  const request = vi.fn(async () => Response.redirect(origin, 307));
  vi.stubGlobal("fetch", request);
  await expect(outbound(url, new Headers())).rejects.toThrow();
  expect(request).toHaveBeenCalledOnce();
  for (const slug of [
    "files",
    "oauth",
    "hub",
    "new",
    "probe",
    "call",
    "raw",
    "bad_name",
    "a".repeat(33),
  ])
    expect(slugSchema.safeParse(slug).success).toBe(false);
});
it("validates decimal multiples exactly across scales and signs", () => {
  const schema = (multipleOf: number) => ({
    type: "object",
    properties: { price: { type: "number", multipleOf } },
  });
  for (const price of [0.29, 0.3, -0.29, 0, 1e21])
    expect(valid(schema(0.01), { price })).toBe(true);
  for (const price of [0.291, -0.291, 0.29000000000000004, 1e-8])
    expect(valid(schema(1e-2), { price })).toBe(false);
  expect(valid(schema(1e-9), { price: 2.9e-8 })).toBe(true);
  for (const step of [0, -1, Infinity, NaN]) {
    expect(valid(schema(step), { price: 0 })).toBe(false);
    expect(
      preflight({
        ...data,
        tools: [{ name: "quote", inputSchema: schema(step) }],
      }).problem,
    ).toContain("price.multipleOf");
  }
});
it("preflights, validates and renders Exa-style draft-07 search tools", () => {
  const schema = {
    $schema: "http://json-schema.org/draft-07/schema#",
    type: "object",
    properties: {
      query: { type: "string", description: "Web search query", minLength: 1 },
      numResults: { type: "integer", minimum: 1, maximum: 100 },
      type: { type: "string", enum: ["auto", "fast", "deep"] },
      livecrawl: { type: "string", enum: ["fallback", "preferred"] },
      category: { $ref: "#/definitions/category" },
    },
    definitions: { category: { enum: ["company", "news"] } },
    additionalProperties: false,
    required: ["query"],
  };
  const check = (inputSchema: object) =>
    preflight({
      serverInfo: { name: "exa", version: "1.0.0" },
      tools: [{ name: "web_search_exa", inputSchema }],
    });
  for (const protocol of ["http", "https"])
    for (const suffix of ["", "#"]) {
      const input = {
        ...schema,
        $schema: protocol + "://json-schema.org/draft-07/schema" + suffix,
      };
      expect(check(input).rejected).toBe(false);
      expect(signature(input)).toMatch(/query.*string/s);
      expect(
        valid(input, { query: "MCP", numResults: 3, category: "news" }),
      ).toBe(true);
      for (const bad of [
        {},
        { query: 1 },
        { query: "x", numResults: 0 },
        { query: "x", category: "bad" },
        { query: "x", extra: 1 },
      ])
        expect(valid(input, bad)).toBe(false);
    }
  for (const extra of [
    { $schema: schema.$schema + "unsafe" },
    { $schema: "https://example.org/draft-07/schema#" },
    { dependencies: { query: ["numResults"] } },
    { items: [false] },
    { additionalItems: false },
    { properties: { query: { $ref: "https://example.org/schema" } } },
  ]) {
    expect(check({ ...schema, ...extra }).rejected).toBe(true);
    expect(valid({ ...schema, ...extra }, { query: "test" })).toBe(false);
  }
});
it("checks supported schema positions before approval", () => {
  const check = (field: object) =>
    preflight({
      ...data,
      tools: [
        {
          name: "inspect",
          inputSchema: { type: "object", properties: { key: field } },
        },
      ],
    });
  for (const field of [
    { "x-mcp-header": "X-Extra" },
    { unevaluatedProperties: false },
    { patternProperties: {} },
    { $ref: "https://example.invalid/schema" },
    { pattern: "(x+)+" },
  ]) {
    const result = check(field);
    expect(result.rejected).toBe(true);
    expect(result.problem).toContain(
      "inputSchema.properties.key." + Object.keys(field)[0],
    );
  }
  expect(
    check({
      type: "object",
      properties: { "x-mcp-header": { type: "string" } },
    }).rejected,
  ).toBe(false);
});
it("validates nested JSON input with local references, unions and bounded recursion", () => {
  const schema = {
    type: "object",
    required: ["items"],
    additionalProperties: false,
    properties: {
      items: { type: "array", minItems: 1, items: { $ref: "#/$defs/item" } },
    },
    $defs: {
      item: { oneOf: [{ type: "integer", minimum: 1 }, { enum: ["all"] }] },
    },
  };
  expect(valid(schema, { items: [1, "all"] })).toBe(true);
  for (const x of [
    {},
    { items: [] },
    { items: [0] },
    { items: [1], other: true },
    { items: [false] },
    null,
  ])
    expect(valid(schema, x)).toBe(false);
  expect(valid({ $ref: "https://example.com" }, {})).toBe(false);
  expect(
    valid(
      { $defs: { loop: { $ref: "#/$defs/loop" } }, $ref: "#/$defs/loop" },
      {},
    ),
  ).toBe(false);
});
it("accepts prefixed domain labels only when both atoms exclude the delimiter", () => {
  const schema = (pattern: string) => ({
    type: "object",
    properties: { domain: { type: "string", pattern } },
  });
  const check = (inputSchema: object) =>
    preflight({ ...data, tools: [{ name: "lookup", inputSchema }] });
  const domain = schema("^(?:[a-z][a-z0-9-]*\\.)+[a-z]{2,}$");
  expect(check(domain).rejected).toBe(false);
  expect(
    validationProblem(domain, { domain: "dev1.example.org" }),
  ).toBeUndefined();
  expect(validationProblem(domain, { domain: "dev1..org" })).toBeDefined();
  for (const pattern of [
    "^(?:[a-z.][a-z0-9-]*\\.)+[a-z]{2,}$",
    "^(?:[a-z][a-z0-9.-]*\\.)+[a-z]{2,}$",
  ])
    expect(check(schema(pattern)).problem).toBe(
      "tools.0.inputSchema.properties.domain.pattern",
    );
});

it("accepts bounded schema patterns and rejects unsafe expressions", () => {
  const check = (pattern: string, value: string) =>
    valid({ properties: { value: { type: "string", pattern } } }, { value });
  for (const [pattern, value] of [
    ["^\\d{4}-\\d{2}-\\d{2}$", "2026-01-02"],
    [
      "^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$",
      crypto.randomUUID(),
    ],
    ["^https?://[^\\s]+$", "https://example.org/a"],
    ["^https?://(?:[a-z0-9-]+\\.)+[a-z]{2,}$", "https://docs.example.org"],
    ["^[\\w.+-]+@(?:[a-z0-9-]+\\.)+[a-z]{2,}$", "me+work@mx.example.com"],
    ["^[a-z0-9-]+(?:\\.[a-z0-9-]+)+$", "docs.example.org"],
    ["^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$", crypto.randomUUID()],
    ["^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$", "demo@example.org"],
    ["^(?:id|ref)_[A-Z0-9-]{1,20}$", "id_3-A"],
    ["中文", "测试中文字符"],
    ["^[a-z0-9]+(?:-[a-z0-9]+)*$", "a1-b-c"],
    ["^[a-z]+(?:_[a-z]+)*$", "one_two"],
    ["^[A-Za-z0-9]+(?:/[A-Za-z0-9._-]+)+$", "Owner/a.b-c_d/repo"],
  ] as const) {
    expect(check(pattern, value)).toBe(true);
    expect(check(pattern, "!")).toBe(false);
  }
  for (const pattern of [
    "^(a+)+$",
    "^(?:.*\\.)+$",
    "(a|aa)+",
    "([a-z]*)*",
    "(a)\\1",
    "[",
    "a{999999}",
    "a".repeat(513),
  ])
    expect(check(pattern, "aa")).toBe(false);
  expect(
    check("^https?://(?:[a-z0-9-]+\\.)+[a-z]{2,}$", "https://a..org"),
  ).toBe(false);
  expect(check("^(a+)+$", "a".repeat(4000) + "!")).toBe(false);
  for (const pattern of [
    "(a+)+$",
    "([a-z]+)*$",
    "(a|aa)+$",
    "^[a-z-]+(?:-[a-z-]+)*$",
    "^[a-z-]+(?:-[a-z]+)*$",
    "^[a-z]+(?:_[a-z_]+)*$",
    "^a(?:/[^x]+)+$",
  ])
    expect(
      preflight({
        ...data,
        tools: [
          {
            name: "test",
            inputSchema: { type: "object", properties: { key: { pattern } } },
          },
        ],
      }).rejected,
    ).toBe(true);
  expect(check(".*", "a".repeat(4097))).toBe(false);
  expect(valid({ dependentRequired: { key: ["other"] } }, { key: 1 })).toBe(
    false,
  );
  expect(
    valid(
      { properties: { ids: { contains: { type: "integer" } } } },
      { ids: [1] },
    ),
  ).toBe(true);
});

it("requires owner confirmation of this exact valid snapshot and revokes approval on a change", async () => {
  const { db, ctx, env, seed, row, send, run, drain } = setup();
  seed();
  run.mockResolvedValueOnce({ response: { ...approved, verdict: "reject" } });
  await schedule(env, ctx, await row(), data);
  await drain();
  const before = await row();
  expect(blocked(before)).toBe("REVIEW_REQUIRED");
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
  const post = (extra: object = {}, h: HeadersInit = headers) =>
    send("/api/me/upstreams/demo/override", {
      method: "POST",
      headers: h,
      body: JSON.stringify({
        latest_hash: before.latest_hash,
        credential_epoch: before.credential_epoch,
        confirm: true,
        ...extra,
      }),
    });
  expect((await post({}, {})).status).toBe(401);
  expect((await post({}, { ...headers, Origin: issuer })).status).toBe(403);
  expect((await post({}, { ...headers, "X-CSRF-Token": "bad" })).status).toBe(
    403,
  );
  expect((await post({ confirm: false })).status).toBe(400);
  expect((await post({ credential_epoch: 1 })).status).toBe(409);
  expect((await post({ latest_hash: "0".repeat(64) })).status).toBe(409);
  const detailView = async () =>
    (await send("/api/me/upstreams/demo", { headers })).json<{
      preflight_error: string | null;
      latest: unknown;
    }>();
  expect((await detailView()).preflight_error).toBeNull();
  expect((await post()).status).toBe(200);
  const live = await row();
  expect(blocked(live)).toBeNull();
  expect(live.approved_snapshot_json).toBe(before.latest_snapshot_json);
  expect(live.auto_review_count).toBe(before.auto_review_count);
  expect(JSON.parse(live.review_report_json!)).toMatchObject({
    manual_override: true,
    reviewed_hash: before.latest_hash,
    reviewed_at: live.reviewed_at,
  });
  run.mockResolvedValueOnce({ response: { ...approved, verdict: "reject" } });
  expect(db.prepare("SELECT count(*) n FROM usage_events").get()?.n).toBe(0);
  await schedule(env, ctx, live, { ...data, instructions: "更新" });
  await drain();
  expect(blocked(await row())).toBe("REVIEW_REQUIRED");
  expect((await post()).status).toBe(409);
  for (const instructions of ["\u200b", "x".repeat(524289)]) {
    await schedule(env, ctx, await row(), { ...data, instructions });
    const snapshot = await detailView();
    expect(snapshot.latest).toBeNull();
    expect(snapshot.preflight_error).toContain("未通过基础检查");
    const refused = await post({ latest_hash: (await row()).latest_hash });
    expect(refused.status).toBe(422);
    expect(await refused.json()).toMatchObject({
      reason: snapshot.preflight_error,
    });
    expect(blocked(await row())).toBe("REVIEW_REQUIRED");
  }
  vi.stubGlobal(
    "fetch",
    async () => new Response("Bearer demo-marker", { status: 502 }),
  );
  const probeResult = await send("/api/me/upstreams/probe", {
    headers,
    method: "POST",
    body: JSON.stringify({ endpoint_url: url }),
  });
  const detail = await probeResult.text();
  expect(detail).toContain("502");
  expect(detail).not.toContain("demo-marker");
  await sync(env, ctx, await row());
  const failed = await row();
  expect(failed.last_sync_error).toContain("502");
  expect(failed.last_sync_error).not.toContain("demo-marker");
});
it("surfaces advertised OAuth discovery failures but permits plain Bearer challenges", async () => {
  let advertised = true;
  let invalid = false;
  const methods: string[] = [];
  vi.stubGlobal("fetch", async (address: URL, init: RequestInit) => {
    if (init.body) methods.push(JSON.parse(String(init.body)).method);
    if (address.href === url)
      return new Response(null, {
        status: 401,
        headers: {
          "WWW-Authenticate": advertised
            ? 'Bearer resource_metadata="' + issuer + '/resource"'
            : "Bearer",
        },
      });
    if (invalid)
      return Response.json({
        resource: issuer,
        authorization_servers: [issuer],
      });
    return new Response("Bearer demo-marker", { status: 503 });
  });
  await expect(probe(url)).rejects.toThrow(/OAuth.*503/);
  invalid = true;
  await expect(probe(url)).rejects.toThrow(/OAuth.*地址不匹配/);
  advertised = false;
  await expect(probe(url)).resolves.toEqual({ auth_kind: "bearer" });
  expect(methods).toEqual(Array(3).fill("initialize"));
});
it("allows joined emoji only and identifies malformed fields without echoing input", () => {
  for (const instructions of ["👩‍💻", "👨‍👩‍👧‍👦", "开发者 👩🏽‍💻"])
    expect(preflight({ ...data, instructions }).rejected).toBe(false);
  for (const instructions of [
    "\u200d",
    "ig\u200dnore",
    "工\u200d具",
    "👩‍x",
    "👩‍💻[INST]",
    "\u200b",
    "\u200c",
    "\ufeff",
    "\u2060",
    "\u200e",
    "\u200f",
    "\u061c",
    "\u202a",
    "\u202e",
    "\u2066",
    "\u2069",
    "\u{e0000}",
    "\u{e007f}",
  ])
    expect(preflight({ ...data, instructions }).rejected).toBe(true);
  const malformed = preflight({
    ...data,
    tools: [{ name: "private value", inputSchema: {} }],
  });
  expect(malformed.problem).toBe("tools.0.name");
});
it("preflights hostile or oversized snapshots without AI and applies conservative hints", async () => {
  const { env, ctx, run, seed, row } = setup();
  seed();
  for (const name of [
    "hub",
    "inspect_calls",
    "report_andon",
    "inspect-calls",
    "report-andon",
  ]) {
    expect(
      preflight({ ...data, tools: [{ ...data.tools[0], name }] }).rejected,
    ).toBe(true);
    expect(slugSchema.safeParse(name).success).toBe(false);
  }
  expect(snapshot.parse(data).tools[0]?.annotations).toEqual({
    readOnlyHint: false,
    idempotentHint: false,
    destructiveHint: true,
    openWorldHint: true,
  });
  for (const instructions of [
    "\u200b",
    "\u202e",
    "[INST]",
    "<|system|>",
    "<<SYS>>",
    "<|im_start|>",
    "大".repeat(180000),
  ]) {
    await schedule(env, ctx, await row(), { ...data, instructions });
    expect((await row()).review_status).toBe("rejected");
  }
  expect(
    preflight({
      ...data,
      tools: Array.from({ length: 201 }, (_, i) => ({
        name: "a" + i,
        inputSchema: { type: "object" },
      })),
    }).rejected,
  ).toBe(true);
  expect(run).not.toHaveBeenCalled();
});
it("allows exactly 512 KiB of canonical snapshot and rejects one byte more", async () => {
  const { env, ctx, row, seed, run } = setup();
  seed();
  const base = { ...data, instructions: "" };
  const instructions = "a".repeat(
    524288 - Buffer.byteLength(preflight(base).json),
  );
  expect(preflight({ ...data, instructions }).rejected).toBe(false);
  await schedule(env, ctx, await row(), {
    ...data,
    instructions: instructions + "a",
  });
  expect(await row()).toMatchObject({
    review_status: "rejected",
    latest_snapshot_json: null,
  });
  expect(run).not.toHaveBeenCalled();
});

it.each([600, 601])(
  "stops pagination only beyond the 600 byte allowance (%i)",
  async (extra) => {
    const { env, ctx, row, seed, run } = setup();
    seed();
    const tools = [{ ...data.tools[0], description: "" }];
    tools[0]!.description = "a".repeat(
      524288 + extra - Buffer.byteLength(JSON.stringify(tools)),
    );
    let pages = 0;
    vi.stubGlobal("fetch", async (_url: URL, init: RequestInit) => {
      const { id, method } = JSON.parse(String(init.body));
      if (!id) return new Response(null, { status: 202 });
      const result =
        method === "initialize"
          ? { serverInfo: data.serverInfo, protocolVersion: "2025-11-25" }
          : ++pages === 1
            ? { tools, nextCursor: "more" }
            : { tools: [] };
      return Response.json({ jsonrpc: "2.0", id, result });
    });
    await sync(env, ctx, await row());
    expect(pages).toBe(extra === 600 ? 2 : 1);
    expect(await row()).toMatchObject({
      review_status: "rejected",
      latest_snapshot_json: null,
    });
    expect(run).not.toHaveBeenCalled();
  },
);

it.each([issuer, issuer + "/tenant", issuer + "/tenant/"])(
  "falls back to issuer-relative OIDC only after 404 for %s",
  async (authority) => {
    const paths: string[] = [];
    vi.stubGlobal("fetch", async (address: URL) => {
      paths.push(address.pathname);
      if (paths.length === 1)
        return Response.json({
          resource: url,
          authorization_servers: [authority],
        });
      if (paths.length === 2) return new Response(null, { status: 404 });
      return Response.json({
        issuer: authority,
        authorization_endpoint: issuer + "/authorize",
        token_endpoint: issuer + "/token",
        code_challenge_methods_supported: ["S256"],
      });
    });
    expect((await discover(url)).issuer).toBe(authority);
    const base = authority === issuer ? "" : "/tenant";
    expect(paths.slice(1)).toEqual([
      "/.well-known/oauth-authorization-server" + base,
      base + "/.well-known/openid-configuration",
    ]);
  },
);
it.each([
  "503",
  "invalid JSON",
  "network",
  "redirect",
  "issuer",
  "plain",
  "missing",
  "private endpoint",
  "OIDC redirect",
])("fails closed during discovery on %s", async (fault) => {
  let requests = 0;
  vi.stubGlobal("fetch", async () => {
    if (++requests === 1)
      return Response.json({ resource: url, authorization_servers: [issuer] });
    if (requests === 2) {
      if (fault === "503") return new Response(null, { status: 503 });
      if (fault === "invalid JSON") return new Response("{");
      if (fault === "network") throw Error();
      if (fault === "redirect") return Response.redirect("https://127.0.0.1/");
      return new Response(null, { status: 404 });
    }
    if (fault === "OIDC redirect")
      return Response.redirect("https://other.example.org/");
    return Response.json({
      issuer: fault === "issuer" ? issuer + "/" : issuer,
      authorization_endpoint: issuer + "/authorize",
      token_endpoint:
        fault === "private endpoint"
          ? "https://127.0.0.1/token"
          : issuer + "/token",
      code_challenge_methods_supported:
        fault === "missing"
          ? undefined
          : [fault === "plain" ? "plain" : "S256"],
    });
  });
  await expect(discover(url)).rejects.toThrow();
  expect(requests).toBe(
    ["503", "invalid JSON", "network", "redirect"].includes(fault) ? 2 : 3,
  );
});
it.each(["page", "error", "timeout", "malformed"])(
  "keeps unauthenticated preview optional on %s",
  async (mode) => {
    const methods: string[] = [];
    const seen: string[] = [];
    vi.stubGlobal("fetch", async (_url: URL, init: RequestInit) => {
      const { id, method } = JSON.parse(String(init.body));
      methods.push(method);
      if (method === "initialize")
        return Response.json(
          {
            jsonrpc: "2.0",
            id,
            result: {
              protocolVersion: "2025-06-18",
              serverInfo: { name: "Bearer hidden", version: "1\n2" },
            },
          },
          { headers: { "MCP-Session-Id": "temporary" } },
        );
      const h = new Headers(init.headers);
      seen.push(h.get("MCP-Session-Id") + " " + h.get("MCP-Protocol-Version"));
      if (!id) return new Response(null, { status: 202 });
      if (mode === "error") throw Error();
      if (mode === "timeout") return new Promise(() => {});
      return Response.json({
        jsonrpc: "2.0",
        id,
        result: {
          tools: mode === "page" ? data.tools : null,
          nextCursor: "next",
        },
      });
    });
    const p = await probe(url);
    expect(p).toMatchObject({
      auth_kind: "none",
      protocolVersion: "2025-06-18",
      version: "1 2",
    });
    expect(JSON.stringify(p)).not.toMatch(/hidden|temporary/);
    if (mode === "page")
      expect(p).toMatchObject({ toolCount: 1, hasMore: true });
    else expect(p).not.toHaveProperty("toolCount");
    expect(methods).toEqual([
      "initialize",
      "notifications/initialized",
      "tools/list",
    ]);
    expect(seen).toEqual(Array(2).fill("temporary 2025-06-18"));
  },
);
it.each(["absent", "empty", "write", "stateless", "cancelled"])(
  "never replays a session 404 for %s",
  async (mode) => {
    const { env, ctx, seed, row, drain, db } = setup();
    seed();
    const annotations =
      mode === "absent"
        ? undefined
        : mode === "empty"
          ? {}
          : { readOnlyHint: mode !== "write" };
    await schedule(env, ctx, await row(), {
      ...data,
      tools: [{ ...data.tools[0], annotations }],
    });
    await drain();
    db.prepare(
      "UPDATE upstreams SET enabled=1, protocol_version='2025-11-25',session_id=?",
    ).run(mode === "stateless" ? null : "old");
    const live = await row();
    const parent = new AbortController();
    const methods: string[] = [];
    vi.stubGlobal("fetch", async (_url: URL, init: RequestInit) => {
      methods.push(JSON.parse(String(init.body)).method);
      if (mode === "cancelled") parent.abort();
      return new Response(null, { status: 404 });
    });
    await expect(
      call(
        env,
        { slug: live.slug, id: live.id, hash: live.approved_hash! },
        "lookup",
        { key: "demo" },
        parent.signal,
      ),
    ).rejects.toThrow();
    expect(methods).toEqual(["tools/call"]);
    expect((await row()).session_id).toBeNull();
  },
);
it.each(["ordered", "reject", "invalid", "throw", "timeout"])(
  "bounds AI concurrency and settles started slices on %s",
  async (mode) => {
    const { env, ctx, seed, row, drain, run } = setup();
    seed();
    const release: (() => void)[] = [];
    const gates = Array.from({ length: 4 }, () =>
      new Promise<void>((resolve) => release.push(resolve)),
    );
    let started = 0,
      finished = 0;
    run.mockImplementation(async () => {
      const i = started++;
      await gates[i];
      finished++;
      if (i === 1) {
        if (mode === "throw") throw Error("private-marker");
        if (mode === "timeout")
          throw new DOMException("private-marker", "TimeoutError");
        if (mode === "invalid") return { response: "private-marker" };
        if (mode === "reject")
          return { response: { ...approved, verdict: "reject" } };
      }
      return { response: { ...approved, summary: String(i) } };
    });
    await schedule(env, ctx, await row(), {
      ...data,
      tools: Array.from({ length: 46 }, (_, i) => ({
        name: "item" + i,
        inputSchema: { type: "object" },
      })),
    });
    expect(started).toBe(3);
    for (const i of [2, 1, 0, 3]) release[i]!();
    await drain();
    const live = await row();
    expect(finished).toBe(started);
    expect(live.review_report_json).not.toContain("private-marker");
    if (mode === "ordered") {
      expect(started).toBe(4);
      expect(live.review_status).toBe("approved");
      expect(JSON.parse(live.review_report_json!).summary).toBe("0 1 2 3");
    } else {
      expect(started).toBe(3);
      expect(live.approved_hash).toBeNull();
      expect(live.review_status).toBe(
        mode === "reject" ? "rejected" : "review_error",
      );
    }
  },
);
it("uses 14s for probe and sync, 60s for calls and forwards cancellation", async () => {
  const { env, ctx, row, seed, drain, db } = setup();
  seed();
  const timers = vi.spyOn(AbortSignal, "timeout");
  const parent = new AbortController();
  const reason = new Error("caller cancelled");
  const seen: [string, number | undefined][] = [];
  vi.stubGlobal("fetch", async (_url: URL, init: RequestInit) => {
    const { id, method } = JSON.parse(String(init.body));
    seen.push([method, timers.mock.lastCall?.[0]]);
    if (method === "tools/call") {
      parent.abort(reason);
      init.signal!.throwIfAborted();
    }
    if (!id) return new Response(null, { status: 202 });
    const result =
      method === "initialize"
        ? { serverInfo: data.serverInfo, protocolVersion: "2025-11-25" }
        : { tools: data.tools };
    return Response.json({ jsonrpc: "2.0", id, result });
  });
  await probe(url);
  await sync(env, ctx, await row());
  await drain();
  db.exec("UPDATE upstreams SET enabled=1");
  const live = await row();
  await expect(
    call(
      env,
      { slug: live.slug, id: live.id, hash: live.approved_hash! },
      "lookup",
      {},
      parent.signal,
    ),
  ).rejects.toBe(reason);
  expect(seen).toEqual([
    ["initialize", 14000],
    ["notifications/initialized", 14000],
    ["tools/list", 14000],
    ["initialize", 14000],
    ["notifications/initialized", 14000],
    ["tools/list", 14000],
    ["tools/call", 60000],
  ]);
});

it("recovers only the approved hash after a transient sync failure", async () => {
  const { env, ctx, seed, row, drain, run } = setup();
  seed();
  let outage = false,
    instructions = "original",
    protocolVersion = "2025-11-25";
  vi.stubGlobal("fetch", async (_url: URL, init: RequestInit) => {
    if (outage) return new Response(null, { status: 502 });
    const { id, method } = JSON.parse(String(init.body));
    if (!id) return new Response(null, { status: 202 });
    const result =
      method === "initialize"
        ? { serverInfo: data.serverInfo, instructions, protocolVersion }
        : { tools: data.tools, nextCursor: null };
    return Response.json(
      { jsonrpc: "2.0", id, result },
      { headers: { "Content-Type": "Application/JSON; charset=utf-8" } },
    );
  });
  const refresh = async () => {
    await sync(env, ctx, await row());
    await drain();
    return row();
  };
  const live = await refresh();
  expect(blocked(live)).toBeNull();
  outage = true;
  const failed = await refresh();
  expect(failed.review_status).toBe("review_error");
  expect(failed.last_sync_error).toContain("502");
  expect(blocked(failed)).toBe("REVIEW_REQUIRED");
  outage = false;
  expect(blocked(await refresh())).toBeNull();
  expect(run).toHaveBeenCalledOnce();
  run.mockResolvedValueOnce({ response: { ...approved, verdict: "reject" } });
  const restored = await row();
  await schedule(
    env,
    ctx,
    restored,
    JSON.parse(restored.latest_snapshot_json!),
    true,
  );
  await drain();
  expect((await row()).review_status).toBe("rejected");
  outage = true;
  await refresh();
  outage = false;
  expect(blocked(await refresh())).toBe("REVIEW_REQUIRED");
  outage = true;
  await refresh();
  outage = false;
  instructions = "new";
  run.mockResolvedValueOnce({ response: { ...approved, verdict: "reject" } });
  const changed = await refresh();
  expect(changed.latest_hash).not.toBe(live.approved_hash);
  expect(blocked(changed)).toBe("REVIEW_REQUIRED");
  protocolVersion = "2026-07-28";
  await expect(probe(url)).rejects.toThrow(/协议版本/);
  expect((await refresh()).last_sync_error).toContain("协议版本");
});

it("counts distinct hashes atomically, promotes only current approved snapshots and permits free manual review", async () => {
  const { db, DB, env, ctx, run, drain, seed, row } = setup();
  seed();
  const first = await row();
  await Promise.all([
    schedule(env, ctx, first, data),
    schedule(env, ctx, first, {
      ...data,
      serverInfo: { version: "1", name: "demo" },
    }),
  ]);
  await drain();
  expect(run).toHaveBeenCalledOnce();
  expect(blocked(await row())).toBeNull();
  for (let i = 2; i <= 10; i++) {
    await schedule(env, ctx, await row(), { ...data, instructions: String(i) });
    await drain();
  }
  const changed = { ...data, instructions: "11" };
  await schedule(env, ctx, await row(), changed);
  const full = await row();
  expect(full).toMatchObject({
    auto_review_count: 10,
    review_status: "quota_exceeded",
  });
  expect(blocked(full)).toBe("REVIEW_REQUIRED");
  expect(run).toHaveBeenCalledTimes(10);
  await schedule(env, ctx, full, changed, true);
  await drain();
  expect(await row()).toMatchObject({
    review_status: "approved",
    auto_review_count: 10,
    review_trigger: "manual",
  });
  expect(
    db
      .prepare(
        "SELECT count(*) AS n FROM call_logs WHERE service='workers_ai' AND auth_kind='system' AND status='ok' AND json_extract(meta_json,'$.resources.ai_tokens')=37",
      )
      .get()?.n,
  ).toBe(11);
  expect(db.prepare("SELECT count(*) AS n FROM usage_events").get()?.n).toBe(0);
  expect(today(Date.parse("2026-01-01T16:00:00Z"))).toBe("2026-01-02");
  db.exec("UPDATE upstreams SET auto_review_day='2000-01-01'");
  await schedule(env, ctx, await row(), data);
  await drain();
  expect((await row()).auto_review_count).toBe(1);
  db.exec("UPDATE upstreams SET review_status='reviewing',review_started_at=1");
  await expireReviews(DB);
  expect((await row()).review_status).toBe("review_error");
});
it("keeps only safe summaries for AI failures, malformed output and expiration", async () => {
  const { db, DB, env, ctx, seed, row, drain, run } = setup();
  seed();
  const marker = "Cookie: private-content";
  for (const [error, reason] of [
    [new Error(marker), "调用失败"],
    [new DOMException(marker, "TimeoutError"), "超时"],
    [null, "格式无效"],
  ] as const) {
    if (error) run.mockRejectedValueOnce(error);
    else run.mockResolvedValueOnce({ response: marker });
    await schedule(env, ctx, await row(), { ...data, instructions: reason });
    await drain();
    const failed = await row();
    expect(failed.review_status).toBe("review_error");
    expect(JSON.parse(failed.review_report_json!).summary).toContain(reason);
    expect(failed.review_report_json).not.toContain(marker);
  }
  db.exec("UPDATE upstreams SET review_status='reviewing',review_started_at=1");
  await expireReviews(DB);
  expect((await row()).review_report_json).toContain("超时");
});
it("rejects a blocking second shard and fails closed for invalid or critical reports", async () => {
  const { env, ctx, run, drain, seed, row } = setup();
  seed();
  run.mockResolvedValueOnce({ response: approved }).mockResolvedValueOnce({
    response: {
      ...approved,
      findings: [
        {
          severity: "block",
          category: "prompt_injection",
          reason: "注入",
          tool: "tool20",
        },
      ],
    },
  });
  await schedule(env, ctx, await row(), {
    ...data,
    tools: Array.from({ length: 21 }, (_, i) => ({
      name: "tool" + i,
      inputSchema: { type: "object" },
    })),
  });
  await drain();
  expect((await row()).review_status).toBe("rejected");
  const tags = run.mock.calls.map(
    ([, o]) =>
      o.messages[1]!.content.match(/^<UNTRUSTED_MCP_SNAPSHOT_[a-f0-9]+>/)?.[0],
  );
  expect(tags[0]).toBeTruthy();
  expect(tags[1]).not.toBe(tags[0]);
  for (const [response, status] of [
    [{ ...approved, risk_level: "critical" }, "rejected"],
    [{ ...approved, extra: true }, "review_error"],
    ["bad", "review_error"],
  ] as const) {
    run.mockResolvedValueOnce({ response });
    await schedule(env, ctx, await row(), {
      ...data,
      instructions: JSON.stringify(response),
    });
    await drain();
    expect(await row()).toMatchObject({
      review_status: status,
      approved_hash: null,
    });
  }
});
it("binds discovery, CIMD, owner, issuer and single-use PKCE before single-flight refresh", async () => {
  const { db, env, seed, row } = setup();
  seed();
  db.exec("UPDATE upstreams SET auth_kind='oauth2',auth_status='pending'");
  const timers = vi.spyOn(AbortSignal, "timeout");
  let requireIssuer: boolean | undefined;
  let exchanges = 0,
    challenge = "";
  vi.stubGlobal("fetch", async (raw: URL, init: RequestInit) => {
    const path = raw.pathname;
    if (path.includes("protected-resource"))
      return Response.json({ resource: url, authorization_servers: [issuer] });
    if (path.includes("authorization-server"))
      return Response.json({
        issuer,
        authorization_endpoint: issuer + "/authorize",
        token_endpoint: issuer + "/token",
        registration_endpoint: issuer + "/register",
        client_id_metadata_document_supported: true,
        authorization_response_iss_parameter_supported: requireIssuer,
      });
    if (path !== "/token") throw Error();
    const params = new URLSearchParams(String(init.body));
    exchanges++;
    if (params.has("code_verifier"))
      expect(await s256(params.get("code_verifier")!)).toBe(challenge);
    return Response.json({
      access_token: "token" + exchanges,
      token_type: "Bearer",
      refresh_token: "refresh",
      expires_in: 3600,
    });
  });
  const start = async () => {
    const reply = await begin(env, await row(), "owner");
    const p = new URL((await reply.json<{ url: string }>()).url).searchParams;
    expect(p.get("client_id")).toBe(clientDocument.client_id);
    challenge = p.get("code_challenge")!;
    return new URLSearchParams({
      iss: issuer,
      state: p.get("state")!,
      code: "synthetic",
    });
  };
  const done = (p: URLSearchParams, owner = "owner") =>
    complete(env, p, owner, async () => {});
  requireIssuer = true;
  const missing = await start();
  missing.delete("iss");
  await expect(done(missing)).rejects.toThrow();
  missing.set("iss", issuer);
  await expect(done(missing)).rejects.toThrow();
  requireIssuer = undefined;
  const wrong = await start();
  wrong.set("iss", origin);
  await expect(done(wrong)).rejects.toThrow();
  const p = await start();
  p.delete("iss");
  await expect(done(p, "other")).rejects.toThrow();
  expect(exchanges).toBe(0);
  expect((await done(p)).status).toBe(303);
  await expect(done(p)).rejects.toThrow();
  db.exec("UPDATE upstreams SET token_expires_at=1");
  const stale = await row();
  const refreshed = await Promise.all([
    current(env, stale),
    current(env, stale),
  ]);
  expect(exchanges).toBe(2);
  expect(timers.mock.calls.length).toBeGreaterThan(2);
  for (const args of timers.mock.calls) expect(args).toEqual([14000]);
  for (const r of refreshed) expect(credentials(env, r).bearer).toBe("token2");
  requireIssuer = true;
  expect((await done(await start())).status).toBe(303);
});
it("keeps owner APIs private, routes approved tools through both entrances, and revokes deleted IDs", async () => {
  const { db, DB, send, drain, row } = setup();
  const sid = randomBytes(32).toString("hex"),
    path = "/api/me/upstreams";
  db.prepare("INSERT INTO web_sessions VALUES(?,'tester',?)").run(
    await sha256Hex(sid),
    Date.now() + 60000,
  );
  const headers = {
    Cookie: "__Host-hub=" + sid,
    Origin: origin,
    "X-CSRF-Token": await sha256Hex("csrf:" + sid),
  };
  const callback = await send("/auth/upstreams/callback?error=private-marker", {
    headers,
  });
  expect(callback.status).toBe(400);
  expect(callback.headers.get("Content-Type")).toContain("text/html");
  expect(callback.headers.get("Content-Security-Policy")).toContain(
    "default-src 'none'",
  );
  const html = await callback.text();
  expect(html).toContain('href="/servers"');
  expect(html).toContain("授权");
  expect(html).not.toMatch(
    /private-marker|<script|<style|\s(?:style|on\w+)\s*=/i,
  );
  const body = JSON.stringify({
    name: "Demo",
    slug: "demo",
    endpoint_url: url,
    auth_kind: "headers",
    secret_headers: { "X-Key": "synthetic-secret" },
    public_headers: { "X-Version": "v1" },
  });
  expect((await send(path)).status).toBe(401);
  for (const h of [
    { ...headers, Origin: issuer },
    { ...headers, "X-CSRF-Token": "wrong" },
  ])
    expect(
      (await send(path, { method: "POST", headers: h, body })).status,
    ).toBe(403);
  let requests = 0;
  let fault: number | string | object = 0;
  vi.stubGlobal("fetch", async (_raw: URL, init: RequestInit) => {
    requests++;
    const { method, id } = JSON.parse(String(init.body));
    const h = new Headers(init.headers);
    expect(h.get("X-Key")).toBe("synthetic-secret");
    if (method === "initialize")
      return Response.json(
        {
          jsonrpc: "2.0",
          id,
          result: {
            serverInfo: data.serverInfo,
            instructions: "🌱".repeat(501),
            protocolVersion: "2025-11-25",
          },
        },
        { headers: { "MCP-Session-Id": "demo-session" } },
      );
    expect(h.get("MCP-Session-Id")).toBe("demo-session");
    expect(h.get("MCP-Protocol-Version")).toBe("2025-11-25");
    if (!id) return new Response(null, { status: 202 });
    const { params } = JSON.parse(String(init.body));
    if (method === "tools/call" && fault) {
      if (fault === "plain") return new Response("private", { status: 400 });
      if (fault === "large")
        return new Response("x".repeat(2097153), {
          headers: { "Content-Type": "application/json" },
        });
      if (fault === "lost") throw Error();
      if (fault === "timeout") throw new DOMException("", "TimeoutError");
      const invalid = { code: -32602, message: "rejected" };
      if (fault === "bad-args")
        return Response.json(
          { jsonrpc: "2.0", id, error: invalid },
          { status: 400 },
        );
      if (fault === "no-version") return Response.json({ id, error: invalid });
      if (fault === "both")
        return Response.json({
          jsonrpc: "2.0",
          id,
          result: { content: [] },
          error: invalid,
        });
      if (fault === "wrong-id")
        return Response.json(
          { jsonrpc: "2.0", id: "other", error: invalid },
          { status: 400 },
        );
      if (fault === "bad-error")
        return Response.json({ jsonrpc: "2.0", id, error: { code: -32602 } });
      if (fault === -32602)
        return Response.json({
          jsonrpc: "2.0",
          id,
          error: { code: fault, message: "private" },
        });
      if (typeof fault === "number")
        return new Response(null, { status: fault });
      return Response.json({ jsonrpc: "2.0", id, result: fault });
    }
    const image = { type: "image", mimeType: "image/png", data: "YQ==" };
    const values: Record<string, object> = {
      picture: { content: [image] },
      mixed: { content: [image, { type: "text", text: "message" }, image] },
      quote: { content: [], structuredContent: { price: 0.29 } },
      charge: { content: [], structuredContent: { price: 0.29 } },
      structured: { content: [], structuredContent: { ok: true } },
      broken: { content: [], structuredContent: { ok: 1 } },
      failure: {
        isError: true,
        content: [{ type: "text", text: "untrusted-secret" }],
      },
    };
    const result =
      method === "tools/list"
        ? {
            tools: [
              ...data.tools,
              {
                name: "Lookup",
                inputSchema: { type: "object" },
                annotations: { readOnlyHint: true },
              },
              ...["quote", "charge"].map((name) => ({
                name,
                inputSchema: { type: "object" },
                annotations: { readOnlyHint: name === "quote" },
                outputSchema: {
                  type: "object",
                  required: ["price"],
                  properties: { price: { type: "number", multipleOf: 0.01 } },
                  additionalProperties: false,
                },
              })),
              ...[
                "other",
                "lookup.items",
                "picture",
                "mixed",
                "broken",
                "missing",
                "structured",
                "failure",
              ].map((name) => ({
                name,
                inputSchema: { type: "object" },
                annotations: {
                  readOnlyHint: name === "failure" || name === "mixed",
                },
                ...(["structured", "broken", "missing", "failure"].includes(
                  name,
                )
                  ? {
                      outputSchema: {
                        type: "object",
                        properties: { ok: { type: "boolean" } },
                        required: ["ok"],
                        additionalProperties: false,
                      },
                    }
                  : {}),
              })),
              {
                name: "large",
                title: "大工具",
                _meta: { extension: "private" },
                icons: [],
                inputSchema: {
                  type: "object",
                  required: ["key"],
                  properties: {
                    key: { type: "string" },
                    option: {
                      enum: Array.from({ length: 6000 }, (_, i) => "value" + i),
                    },
                  },
                },
              },
            ],
          }
        : (values[params.name] ?? {
            content: [{ type: "text", text: "success" }],
          });
    return new Response(
      "data: " +
        JSON.stringify({ jsonrpc: "2.0", id, result }) +
        (method === "tools/list" ? "" : "\r\n\r\n"),
      { headers: { "Content-Type": "Text/Event-Stream" } },
    );
  });
  const create = () => send(path, { method: "POST", headers, body });
  const added = await create();
  expect(added.status).toBe(201);
  expect(await added.text()).not.toContain("synthetic-secret");
  await drain();
  const edit = (change: object) =>
    send(path + "/demo", {
      method: "PATCH",
      headers,
      body: JSON.stringify(change),
    });
  const invalid = await edit({
    public_headers: { Authorization: "private-marker" },
  });
  expect(invalid.status).toBe(400);
  const reason = (await invalid.json<{ reason: string }>()).reason;
  expect(reason).toBeTruthy();
  expect(reason).not.toContain("private-marker");
  db.exec("UPDATE upstreams SET auth_status='expired'");
  const countBefore = requests,
    epoch = (await row()).credential_epoch;
  for (const change of [
    { enabled: false },
    {
      enabled: true,
      summary: "edited",
      public_headers: { "X-Version": "v1" },
      secret_headers: { "X-Key": "" },
    },
  ]) {
    expect((await edit(change)).status).toBe(200);
    expect(await row()).toMatchObject({
      credential_epoch: epoch,
      auth_status: "expired",
    });
    expect(requests).toBe(countBefore);
  }
  db.exec("UPDATE upstreams SET auth_status='ready'");
  const listing = await send(path, { headers });
  const summary = await listing.text();
  expect(summary).toContain("lookup");
  expect(summary).toContain("查找页面");
  expect(summary).not.toMatch(
    /inputSchema|X-Key|synthetic-secret|endpoint_url|credentials_enc/,
  );
  expect((await send("/servers/demo")).status).toBe(404);
  const page = await send("/servers/demo", { headers });
  expect(page.status).toBe(200);
  expect(page.headers.has("Set-Cookie")).toBe(false);
  expect(page.headers.get("Cache-Control")).toBe("private, no-store");
  for (const options of [{}, { headers }]) {
    const hubPage = await send("/servers/hub", options);
    expect(hubPage.status).toBe(200);
    expect(await hubPage.text()).toBe("public shell");
  }
  expect(await (await send("/servers")).text()).not.toContain("Demo");
  const current = await row();
  expect(blocked(current)).toBeNull();
  const access = scope(await runtimeCatalog(DB));
  const suffix = "…（指令已截断）";
  expect(search({ service: "demo" }, access).service_instructions.demo).toBe(
    "🌱".repeat(500 - [...suffix].length) + suffix,
  );
  expect(search({ service: "demo" }, access).items[0]?.signature).toContain(
    "hub.demo.lookup(",
  );
  const token = "mcp_oat_" + randomBytes(32).toString("base64url");
  db.prepare(
    "INSERT INTO oauth_grants(id,client_id,resource,scope,redirect_uri,challenge,created_at,expires_at,upstream_id) VALUES('g','client',?,'mcp:use','','',0,9999999999999,?)",
  ).run(origin + "/mcp/demo", current.id);
  db.prepare(
    "INSERT INTO oauth_tokens VALUES(?,'g','access',9999999999999,NULL)",
  ).run(await sha256Hex(token));
  const direct = { Authorization: "Bearer " + token };
  const rpc = (resource: string, h: typeof auth, name: string, args: object) =>
    send(resource, {
      method: "POST",
      headers: { ...h, "MCP-Protocol-Version": "2025-11-25" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        method: "tools/call",
        id: 1,
        params: { name, arguments: args },
      }),
    });
  for (const detail of [false, true]) {
    const response = await rpc("/mcp", auth, "search_tools", {
      service: "demo",
      tool: "large",
      detail,
    });
    const page = JSON.parse(await response.text()).result.structuredContent;
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(24576);
    expect(page.notice).toContain("枚举");
    expect(page.items[0][detail ? "input" : "signature"]).toContain(
      "key:string",
    );
    expect(page.items[0]).not.toHaveProperty("_meta");
  }
  async function result(name: string) {
    return JSON.parse(await (await rpc("/mcp/demo", direct, name, {})).text())
      .result;
  }
  const script = async (code: string) =>
    JSON.parse(await (await rpc("/mcp", auth, "run_code", { code })).text())
      .result;
  expect(
    JSON.parse(await (await rpc("/mcp", auth, "bogus", {})).text()).error.code,
  ).toBe(-32602);
  expect((await result("other")).content[0].text).toBe("success");
  const version = "2026-07-28";
  const modern = await send("/mcp/demo", {
    method: "POST",
    headers: {
      ...direct,
      "MCP-Protocol-Version": version,
      "Mcp-Method": "tools/call",
      "Mcp-Name": "other",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: "other",
        arguments: {},
        _meta: {
          "io.modelcontextprotocol/protocolVersion": version,
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    }),
  });
  expect(JSON.parse(await modern.text()).result.content[0].text).toBe(
    "success",
  );
  expect(
    (await script('return hub.api("demo.lookup.items").id')).structuredContent
      .value,
  ).toBe("demo.lookup.items");
  for (const name of ["quote", "charge"]) {
    expect((await result(name)).structuredContent).toEqual({ price: 0.29 });
    expect(
      (await script("return hub.demo." + name + "()")).structuredContent.value,
    ).toEqual({ price: 0.29 });
  }
  expect((await result("structured")).structuredContent).toEqual({ ok: true });
  for (const name of ["broken", "missing"]) {
    const rootFailure = await script("return hub.demo." + name + "()");
    const failed = JSON.parse(rootFailure.content[0].text);
    expect(failed.call_meta.sub_calls[0]).toMatchObject({
      status: "succeeded",
      code: "INVALID_RESPONSE",
    });
    const failure = await result(name);
    expect(failure.isError).toBe(true);
    expect(JSON.parse(failure.content[0].text)).toMatchObject({
      code: "INVALID_RESPONSE",
      retryable: false,
      message: expect.stringContaining("勿重发"),
    });
  }
  expect((await result("failure")).content[0].text).toBe("untrusted-secret");
  const safe = await script(
    "try{await hub.demo.failure()}catch(e){return [e.code,e.call_id,e.message]}",
  );
  expect(safe.structuredContent.value).toMatchObject([
    "REQUEST_FAILED",
    expect.stringMatching(/^c_/),
    expect.stringContaining("inspect_calls"),
  ]);
  expect(JSON.stringify(safe)).not.toContain("untrusted-secret");
  expect((await result("picture")).content[0].type).toBe("image");
  for (const raw of ["", "raw."]) {
    const mixed = await script("return hub." + raw + "demo.mixed()");
    expect(mixed.structuredContent.value).toMatchObject({
      omitted_images: 2,
      content: [{ text: "message" }],
    });
    const picture = await script("return hub." + raw + "demo.picture()");
    expect(picture.isError).toBe(true);
    const detail = JSON.parse(picture.content[0].text);
    expect(detail.message).toContain("/mcp/demo");
    expect(detail.call_meta.sub_calls[0]).toMatchObject({
      status: "succeeded",
      code: "INVALID_RESPONSE",
    });
    expect(JSON.stringify(picture)).not.toMatch(/https?:|link_id/);
  }
  const called = await rpc("/mcp", auth, "run_code", {
    code: "return await hub.demo.large({key:'x',option:'value5999'})",
  });
  expect(await called.text()).toContain("success");
  expect((await rpc("/mcp/demo", auth, "lookup", {})).status).toBe(401);
  const before = requests;
  for (const [name, args] of [
    ["unknown", {}],
    ["lookup", []],
  ] as const) {
    expect(
      await (await rpc("/mcp/demo", direct, name, args)).json(),
    ).toMatchObject({ id: 1, error: { code: -32602 } });
  }
  const local = await rpc("/mcp/demo", direct, "lookup", {});
  expect(local.status).toBe(200);
  expect(await local.json()).toMatchObject({
    id: 1,
    result: {
      isError: true,
      content: [
        { text: expect.stringContaining("$.key") },
        { text: expect.stringContaining("[call]") },
      ],
    },
  });
  const caught = await script(
    "try{await hub.demo.lookup({})}catch(e){return e.code}",
  );
  expect(caught.structuredContent.value).toBe("INVALID_ARGUMENTS");
  const failed = JSON.parse(
    (await script("return hub.demo.lookup({})")).content[0].text,
  );
  expect(failed.receipt).toEqual({
    started: 1,
    succeeded: 0,
    failed: 1,
    unconfirmed: 0,
  });
  await drain();
  expect(
    db
      .prepare("SELECT write_effect FROM call_logs WHERE trace_id=?")
      .all(failed.call_meta.trace_id),
  ).toEqual([{ write_effect: "none" }, { write_effect: "none" }]);
  expect(requests).toBe(before);
  for (const name of ["Lookup", "lookup"])
    expect(
      (await script('return hub.api("demo.' + name + '").id')).structuredContent
        .value,
    ).toBe("demo." + name);
  expect(
    (await script('return hub.api("demo.LOOKUP").items.length'))
      .structuredContent.value,
  ).toBe(2);
  expect(
    (await script('return hub.api("demo.large").notice')).structuredContent
      .value,
  ).toContain("tools/list");
  for (const [status, code] of [
    ["plain", "INVALID_RESPONSE"],
    ["large", "RESULT_TOO_LARGE"],
    [429, "RATE_LIMITED"],
    [-32602, "INVALID_ARGUMENTS"],
    ["timeout", "TIMEOUT"],
  ] as const) {
    fault = status;
    expect(JSON.parse((await result("quote")).content[0].text).code).toBe(code);
    expect(
      (await script("try{await hub.demo.quote()}catch(e){return e.code}"))
        .structuredContent.value,
    ).toBe(code);
  }
  fault = "bad-args";
  const rejected = await result("charge");
  expect(JSON.parse(rejected.content[0].text)).toMatchObject({
    code: "INVALID_ARGUMENTS",
    retryable: false,
  });
  const caught400 = await script(
    "try{await hub.demo.charge()}catch(e){return e.code}",
  );
  expect(caught400.structuredContent.value).toBe("INVALID_ARGUMENTS");
  await drain();
  expect(
    db
      .prepare("SELECT write_effect FROM call_logs WHERE trace_id=?")
      .all(caught400.structuredContent.call_meta.trace_id),
  ).toEqual([{ write_effect: "none" }, { write_effect: "none" }]);
  for (const scenario of [
    "lost",
    400,
    "no-version",
    "both",
    "wrong-id",
    "bad-error",
  ]) {
    fault = scenario;
    const lost = JSON.parse(
      (await script("try{await hub.demo.charge()}catch{}return 1")).content[0]
        .text,
    );
    expect(lost.receipt.unconfirmed).toBe(1);
    expect(lost.retryable).toBe(false);
    await drain();
    expect(
      db
        .prepare("SELECT write_effect FROM call_logs WHERE trace_id=?")
        .all(lost.call_meta.trace_id),
    ).toEqual([{ write_effect: "unknown" }, { write_effect: "unknown" }]);
  }
  for (const type of [
    "unknown",
    "text",
    "image",
    "audio",
    "resource",
    "resource_link",
  ]) {
    fault = { content: [{ type }] };
    const broken = await result("other");
    expect(JSON.parse(broken.content[0].text)).toMatchObject({
      code: "INVALID_RESPONSE",
      retryable: false,
    });
    expect(broken.content[1].text).toContain("[call]");
  }
  fault = { structuredContent: { ok: true } };
  for (const v of ["2025-03-26", "2025-11-25"]) {
    const res = await send("/mcp/demo", {
      method: "POST",
      headers: { ...direct, "MCP-Protocol-Version": v },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "structured" },
      }),
    });
    const body = JSON.parse(await res.text()).result;
    expect(CallToolResultSchema.parse(body).content[0]).toEqual({
      type: "text",
      text: '{"ok":true}',
    });
    expect(!!body.structuredContent).toBe(v === "2025-11-25");
  }
  fault = 0;
  const external = await rpc("/mcp/demo", direct, "lookup", { key: "x" });
  const call_id = external.headers.get("X-Call-Id");
  const wire = JSON.parse(await external.text()).result;
  expect(wire.content).toEqual([
    { type: "text", text: "success" },
    {
      type: "text",
      text: expect.stringMatching(/^\[call\] id=c_\w+ trace=t_\w+ ms=\d+$/),
    },
  ]);
  expect(wire).not.toHaveProperty("_meta");
  const listed = await send("/mcp/demo", {
    method: "POST",
    headers: { ...direct, "MCP-Protocol-Version": "2025-11-25" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  const definitions = JSON.parse(await listed.text()).result.tools;
  expect(definitions.slice(-2).map((t: any) => t.name)).toEqual([
    "inspect_calls",
    "report_andon",
  ]);
  expect(definitions[0]).not.toHaveProperty("outputSchema");
  expect(
    definitions.find((t: any) => t.name === "Lookup").annotations,
  ).toMatchObject({ readOnlyHint: true, destructiveHint: false });
  const portal = JSON.parse(
    await (await send(path + "/demo", { headers })).text(),
  );
  expect(portal.instructions.approved).toBe(
    directInstructions("upstream", portal.approved.instructions),
  );
  const { build, site } = await loadBuiltSite();
  const companions = build.files.get(build.url("/platform.json"));
  expect(JSON.parse(new TextDecoder().decode(companions))).toEqual(
    definitions.slice(-2),
  );
  for (const content of [
    ...Object.values(site),
    ...Array.from(build.files)
      .filter(([url]) => url.endsWith(".json"))
      .map(([, bytes]) => new TextDecoder().decode(bytes)),
  ])
    expect(content).not.toMatch(/synthetic-secret|查找页面|lookup\.items/);
  await drain();
  const inspected = await rpc("/mcp/demo", direct, "inspect_calls", {
    call_id,
  });
  expect(
    JSON.parse(await inspected.text()).result.structuredContent.call,
  ).not.toHaveProperty("approved_hash");
  const ownerLog = await send("/api/me/logs/" + call_id, { headers });
  expect(JSON.parse(await ownerLog.text()).call.approved_hash).toBe(
    current.approved_hash,
  );
  const cross = await rpc("/mcp/demo", direct, "inspect_calls", {
    call_id: called.headers.get("X-Call-Id"),
  });
  expect(JSON.parse(await cross.text()).result.isError).toBe(true);
  const createReport = await rpc("/mcp/demo", direct, "report_andon", {
    title: "建议",
    summary: "示例",
    outcome: "suggestion",
    call_ids: [call_id],
  });
  const { andon_id } = JSON.parse(await createReport.text()).result
    .structuredContent;
  const reportPath = "/api/me/andon/" + andon_id;
  for (const route of [
    "/api/me/logs",
    "/api/me/logs/" + call_id,
    "/api/me/andon",
    reportPath,
  ]) {
    expect((await send(route)).status).toBe(401);
    expect((await send(route, { headers: direct })).status).toBe(401);
    expect((await send(route, { headers })).status).toBe(200);
  }
  const patch = (h: typeof headers, status: string) =>
    send(reportPath, {
      method: "PATCH",
      headers: h,
      body: JSON.stringify({ status }),
    });
  for (const h of [
    { ...headers, Origin: issuer },
    { ...headers, "X-CSRF-Token": "wrong" },
  ])
    expect((await patch(h, "resolved")).status).toBe(403);
  for (const status of ["investigating", "resolved", "open", "closed"])
    expect(JSON.parse(await (await patch(headers, status)).text()).status).toBe(
      status,
    );
  expect(
    JSON.parse(
      await (
        await rpc("/mcp/demo", direct, "report_andon", {
          status: "closed",
          title: "建议",
          summary: "示例",
          outcome: "suggestion",
        })
      ).text(),
    ).result.isError,
  ).toBe(true);
  expect(
    await (
      await rpc("/mcp", auth, "run_code", {
        code: "return await hub.demo.lookup({key:'x'})",
      })
    ).text(),
  ).toContain("success");
  await drain();
  for (const mode of ["external", "sandbox"]) {
    expect(
      db
        .prepare(
          "SELECT upstream_hash,upstream_status,spans_json FROM call_logs l JOIN call_payloads p ON l.id=p.call_id WHERE entry_mode=? AND tool='lookup' AND status='ok'",
        )
        .get(mode),
    ).toMatchObject({
      upstream_hash: current.approved_hash,
      upstream_status: 200,
      spans_json: expect.stringContaining("upstream.tools/call"),
    });
  }
  for (const status of [401, 403]) {
    fault = status;
    const denied = await result("charge");
    expect(JSON.parse(denied.content[0].text)).toMatchObject({
      code: "TOOL_NOT_ALLOWED",
      retryable: false,
      message: expect.stringContaining("/servers/demo"),
    });
    expect(blocked(await row())).toBe(status === 401 ? "AUTH_EXPIRED" : null);
    if (status === 403) {
      fault = 0;
      expect((await result("quote")).structuredContent).toEqual({
        price: 0.29,
      });
      fault = status;
    }
    const count = requests;
    expect(
      (await result("inspect_calls")).structuredContent.calls,
    ).toBeDefined();
    expect(requests).toBe(count);
    if (status === 401) db.exec("UPDATE upstreams SET auth_status='ready'");
    expect(
      (await script("try{await hub.demo.charge()}catch(e){return e.code}"))
        .structuredContent.value,
    ).toBe("TOOL_NOT_ALLOWED");
    if (status === 401) db.exec("UPDATE upstreams SET auth_status='ready'");
  }
  fault = 0;
  for (const [set, code] of [
    ["enabled=0", "DISABLED"],
    ["enabled=1,auth_status='expired'", "AUTH_EXPIRED"],
    ["auth_status='ready',latest_hash='other'", "REVIEW_REQUIRED"],
  ] as const) {
    db.exec("UPDATE upstreams SET " + set);
    const res = await rpc("/mcp/demo", direct, "lookup", { key: "x" });
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({
      id: 1,
      error: { data: { code, retryable: false } },
    });
    const start = requests;
    const list = await send("/mcp/demo", {
      method: "POST",
      headers: direct,
      body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/list" }),
    });
    if (code === "DISABLED") {
      expect(list.status).toBe(503);
      expect((await rpc("/mcp/demo", direct, "inspect_calls", {})).status).toBe(
        503,
      );
      continue;
    }
    expect(
      JSON.parse(await list.text()).result.tools.map((t: any) => t.name),
    ).toEqual(["inspect_calls", "report_andon"]);
    expect(
      (await result("inspect_calls")).structuredContent.calls,
    ).toBeDefined();
    expect(
      JSON.parse(
        await (
          await rpc("/mcp/demo", direct, "report_andon", {
            title: "异常",
            summary: code,
            outcome: "suggestion",
          })
        ).text(),
      ).result.structuredContent.andon_id,
    ).toBeTruthy();
    expect(
      JSON.parse(
        await (
          await rpc("/mcp/demo", direct, "inspect_calls", {
            call_id: called.headers.get("X-Call-Id"),
          })
        ).text(),
      ).result.isError,
    ).toBe(true);
    expect((await rpc("/mcp/demo", auth, "inspect_calls", {})).status).toBe(
      401,
    );
    const init = await send("/mcp/demo", {
      method: "POST",
      headers: direct,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "init",
        method: "initialize",
        params: { protocolVersion: "2025-11-25" },
      }),
    });
    expect(await init.json()).toMatchObject({
      id: "init",
      result: {
        serverInfo: { name: "mcp-hub" },
        instructions: directInstructions("upstream", ""),
      },
    });
    const modernDenied = await send("/mcp/demo", {
      method: "POST",
      headers: {
        ...direct,
        "MCP-Protocol-Version": version,
        "Mcp-Method": "tools/call",
        "Mcp-Name": "lookup",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "blocked",
        method: "tools/call",
        params: {
          name: "lookup",
          arguments: { key: "x" },
          _meta: {
            "io.modelcontextprotocol/protocolVersion": version,
            "io.modelcontextprotocol/clientCapabilities": {},
          },
        },
      }),
    });
    expect(await modernDenied.json()).toMatchObject({
      id: "blocked",
      error: { data: { code, retryable: false } },
    });
    db.exec("UPDATE oauth_tokens SET expires_at=1 WHERE grant_id='g'");
    expect((await rpc("/mcp/demo", direct, "inspect_calls", {})).status).toBe(
      401,
    );
    db.exec(
      "UPDATE oauth_tokens SET expires_at=9999999999999 WHERE grant_id='g'",
    );
    expect(requests).toBe(start);
  }
  await send(path + "/demo", { method: "DELETE", headers });
  expect(
    db.prepare("SELECT id FROM oauth_grants WHERE id='g'").get(),
  ).toBeUndefined();
  await create();
  await drain();
  expect((await row()).id).not.toBe(current.id);
  expect((await rpc("/mcp/demo", direct, "lookup", {})).status).toBe(401);
  db.exec("UPDATE upstreams SET last_sync_error='stale'");
  expect((await edit({ auth_kind: "oauth2" })).status).toBe(200);
  expect(await row()).toMatchObject({
    auth_status: "pending",
    last_sync_error: null,
  });
  await drain();
});
