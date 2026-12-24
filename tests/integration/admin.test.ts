import { compatibility } from "../integration/harness";
import { beforeAll, afterAll, it, expect, vi } from "vitest";
import { generateKeyPair, exportJWK, SignJWT } from "jose";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { readFileSync } from "node:fs";
import { admin } from "../../gateway/admin/http";
import { runtime, settings } from "../../gateway/policy/runtime";
import type { Env } from "../../gateway/router";
import { pages } from "../../scripts/build";
const issuer = "https://test-admin.cloudflareaccess.com",
  origin = "https://mcp.isok.dev",
  email = "admin@example.invalid";
let token: string, mf: Miniflare, env: Env;
const query = vi.fn(async () => ({ data: [] }));
beforeAll(async () => {
  mf = new Miniflare(
    convertV4MiniflareOptions({
      ...compatibility,
      modules: [
        {
          type: "ESModule",
          path: "admin-test.mjs",
          contents: "export default {fetch(){return new Response()}}",
        },
      ],
      d1Databases: ["DB"],
    }),
  );
  const db = await mf.getD1Database("DB");
  for (const m of ["0001_init", "0002_credits"])
    await db.exec(
      readFileSync("gateway/migrations/" + m + ".sql", "utf8").replaceAll(
        "\n",
        " ",
      ),
    );
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const jwk = await exportJWK(publicKey);
  vi.stubGlobal("fetch", async () =>
    Response.json({ keys: [{ ...jwk, kid: "test" }] }),
  );
  token = await new SignJWT({
    email,
    iss: issuer,
    aud: "test",
    sub: "operator",
  })
    .setExpirationTime("5m")
    .setProtectedHeader({ alg: "RS256", kid: "test" })
    .sign(privateKey);
  env = {
    ACCESS_ISSUER: issuer,
    ACCESS_AUD: "test",
    ACCESS_ALLOWED_EMAIL: email,
    DB: db,
    SQL: { query },
    LEDGER: {
      idFromName: vi.fn(),
      get: () => ({ fetch: async () => Response.json(12) }),
    },
  } as unknown as Env;
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await mf.dispose();
});
async function request(
  path: string,
  method = "GET",
  body?: unknown,
  headers: Record<string, string> = {},
) {
  const res = await admin(
    new Request(origin + (path === "admin" ? "/admin" : "/api/admin/" + path), {
      method,
      headers: {
        Origin: origin,
        "Content-Type": "application/json",
        "X-Admin-CSRF": "1",
        "Cf-Access-Jwt-Assertion": token,
        ...headers,
      },
      body: JSON.stringify(body),
    }),
    env,
  );
  expect(res.headers.get("cache-control")).toBe("private, no-store");
  expect(res.headers.get("content-security-policy")).not.toContain(
    "unsafe-inline",
  );
  return res;
}
it("ships only external scripts and styles on all pages", async () => {
  const panel = await request("admin");
  expect(panel.status).toBe(200);
  const files = await pages();
  expect(Object.keys(files)).toEqual(
    expect.arrayContaining(["account.html", "servers/index.html"]),
  );
  for (const page of [await panel.text(), ...Object.values(files)])
    expect(page).not.toMatch(
      /<style\b|<script(?![^>]* src=)|\s(?:style|on\w+)=/i,
    );
  expect(files["index.html"]).not.toContain("data-id=");
  expect(files["account.html"].match(/data-id=/g)).toHaveLength(91);
  expect(files["servers/index.html"].match(/class="tile"/g)).toHaveLength(3);
  expect(panel.headers.get("content-security-policy")).not.toContain(
    "unsafe-inline",
  );
  for (const asset of [
    "client/main.ts",
    "client/account.ts",
    "client/connect.ts",
    "client/admin/admission.ts",
    "client/admin/audit.ts",
    "client/admin/limits.ts",
    "client/admin.ts",
    "client/ui.ts",
    "assets/style.css",
    "assets/admin.css",
  ])
    expect(readFileSync("web/" + asset, "utf8")).not.toMatch(
      /innerHTML|cssText|unsafe-inline|data:image/,
    );
  expect(readFileSync("shared/security.ts", "utf8")).not.toContain(
    "unsafe-inline",
  );
});
it("keeps the guide one click from copy and usage limits outside setup", async () => {
  const files = await pages();
  const guide = files["index.html"].split('<dialog id="help"')[1];
  expect(guide).toContain('<section class="connect" data-slug="hub">');
  expect(guide).toContain('<div class="addr address"><code></code></div>');
  expect(guide).not.toMatch(/<h3>|X-API-Key/);
  const detail = files["servers/bilibili.html"];
  expect(detail).toMatch(/<summary>价格与使用限制<\/summary>.*转写/);
  expect(detail).not.toMatch(/9007199254740991|<span>可选<\/span>/);
  const setup = detail.split('<dialog id="setup"')[1].split("</dialog>")[0];
  expect(setup).toContain("Streamable HTTP");
  expect(setup).toContain('<a href="/account" hidden>');
  expect(setup).not.toMatch(/并发|缓存|GiB/);
  const editor = files["account.html"].split('<template id="editor">')[1];
  expect(editor).toContain('<dialog aria-label="接入端点">');
  expect(
    editor.match(/role="switch".*?<\/button><details class="fold"><summary/g),
  ).toHaveLength(3);
  expect(editor).not.toMatch(/<details[^>]* open/);
});
it.each(["Origin", "X-Admin-CSRF", "Content-Type", "Cf-Access-Jwt-Assertion"])(
  "rejects invalid %s on writes",
  async (field) => {
    expect(
      (await request("config/reset", "POST", {}, { [field]: "wrong" })).status,
    ).toBe(403);
  },
);
it("filters metrics only by enumerated dimensions", async () => {
  expect((await request("overview?window=30d&auth=key")).status).toBe(200);
  expect(query).toHaveBeenCalledWith({
    query: expect.stringContaining("blob8 = 'key'"),
  });
  expect((await request("overview?auth=other")).status).toBe(400);
  await expect(
    (await request("overview?window=7d&auth=anon")).json(),
  ).resolves.toMatchObject({ used: 12 });
});
it.each([
  { ipLimit: -1 },
  { paidDaily: 50001 },
  { freeDaily: 9001 },
  { paidDaily: -1 },
  { freeDaily: -1 },
  { overrides: { get_frames: 1 } },
  { overrides: { "bilibili.get_frames": 1 } },
  { overrides: { resolve_link: -1 } },
  {
    services: {
      bilibili: { enabled: false, maintenanceMessage: "a".repeat(241) },
    },
  },
])("rejects unsafe configuration %j", async (data) => {
  expect(
    (await request("config", "PUT", { ...settings.parse({}), ...data })).status,
  ).toBe(400);
});
it.each([
  { freeDaily: 0, paidDaily: 0 },
  { freeDaily: 9000, paidDaily: 50000 },
])("accepts pool limits %j", async (limits) => {
  const c = settings.parse(limits);
  expect((await request("config", "PUT", c)).status).toBe(200);
  expect(await runtime(env.DB)).toEqual(c);
});
it("drops stale overrides on read and accepts replacement qualified prices", async () => {
  const c = settings.parse({
    overrides: { "bilibili.search": 7, "netease-music.search": 9 },
  });
  expect((await request("config", "PUT", settings.parse({}))).status).toBe(200);
  await env.DB.prepare(
    "UPDATE runtime_config SET value_json=? WHERE key='overrides'",
  )
    .bind(JSON.stringify({ bili_search: 10, ...c.overrides }))
    .run();
  expect(await (await request("config")).json()).toEqual({
    ...c,
    ignoredOverrides: 1,
  });
  const fresh = { prepare: env.DB.prepare.bind(env.DB) } as D1Database;
  expect(await runtime(fresh)).toEqual(c);
  expect((await request("config", "PUT", c)).status).toBe(200);
  expect(await (await request("config")).json()).toEqual(c);
});
it("invalidates cached config, audits and restores", async () => {
  await runtime(env.DB);
  const c = settings.parse({ paidDaily: 5000 });
  expect((await request("config", "PUT", c)).status).toBe(200);
  expect(await runtime(env.DB)).toEqual(c);
  expect(await (await request("config")).json()).toEqual(c);
  expect((await request("config/reset", "POST", {})).status).toBe(200);
  expect((await runtime(env.DB)).paidDaily).toBe(50000);
  const logs = (await (await request("audit")).json()) as any[];
  expect(logs).toContainEqual(
    expect.objectContaining({
      actor: email,
      target: "paidDaily",
      before_json: "5000",
      after_json: "50000",
    }),
  );
});
it("credits require a reason, idempotency key and sufficient balance", async () => {
  await env.DB.exec(
    "INSERT INTO users VALUES('member',22,'tester','active',0,0)",
  );
  const adjust = (delta: number, idempotencyKey: string, reason = "人工入账") =>
    request("users/member/credits", "POST", { delta, idempotencyKey, reason });
  expect((await adjust(20, "key", " ")).status).toBe(400);
  for (const r of await Promise.all([adjust(20, "key"), adjust(20, "key")]))
    expect(r.status).toBe(200);
  expect((await adjust(1, "key")).status).toBe(400);
  expect((await adjust(-21, "over")).status).toBe(400);
  expect((await adjust(-10, "debit")).status).toBe(200);
  expect(
    await env.DB.prepare("SELECT balance FROM users WHERE id='member'").first(
      "balance",
    ),
  ).toBe(10);
  for (const table of ["admin_audit_logs", "credit_ledger"])
    expect(
      await env.DB.prepare(
        "SELECT count(*) n FROM " + table + " WHERE id LIKE 'admin:%'",
      ).first("n"),
    ).toBe(2);
  await env.DB.exec("DELETE FROM users WHERE id='member'");
});
it("rolls back writes if audit storage rejects the transaction", async () => {
  await env.DB.exec(
    "INSERT INTO users VALUES('rollback',33,'test','active',0,0)",
  );
  await env.DB.prepare(
    "CREATE TRIGGER no_audit BEFORE INSERT ON admin_audit_logs BEGIN SELECT RAISE(ABORT,'blocked'); END",
  ).run();
  try {
    expect(
      (
        await request("users/rollback/credits", "POST", {
          delta: 9,
          reason: "test",
          idempotencyKey: "rollback",
        })
      ).status,
    ).toBe(503);
    expect(
      await env.DB.prepare(
        "SELECT * FROM credit_ledger WHERE user_id='rollback'",
      ).first(),
    ).toBeNull();
  } finally {
    await env.DB.exec(
      "DROP TRIGGER no_audit;DELETE FROM users WHERE id='rollback'",
    );
  }
});
it("manages user lifecycle and revokes single or all keys", async () => {
  await env.DB.exec(
    "INSERT INTO users VALUES('u',1,'test','active',1,0); INSERT INTO api_keys VALUES('k','u','a','p','hash',1,NULL,NULL),('l','u','b','q','other',1,NULL,NULL)",
  );
  for (const status of ["active", "disabled", "active"])
    expect((await request("users/u", "PATCH", { status })).status).toBe(200);
  expect((await request("keys/k", "DELETE")).status).toBe(200);
  expect(await (await request("users")).json()).toMatchObject([
    { active_keys: 1, endpoints: 0 },
  ]);
  expect((await request("users/u/keys", "DELETE")).status).toBe(200);
  expect(await (await request("users")).json()).toMatchObject([
    { active_keys: 0 },
  ]);
});
