import { services } from "../../shared/services";
import { migrate } from "../migrations";
import { it, expect, beforeAll, afterAll, vi } from "vitest";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { compatibility } from "./harness";
import gateway, { type Env } from "../../gateway/router";
import { origin } from "../../gateway/account/identity";
import { sha256Hex, s256 } from "../../shared/crypto";
import { cleanup } from "../../gateway/oauth/http";

const sid = "a".repeat(64),
  cookie = "__Host-hub=" + sid,
  other = "__Host-hub=" + "b".repeat(64);
const redirect_uri = "http://127.0.0.1:52221/connect",
  code_verifier = "x".repeat(64);
const resource = origin + "/mcp",
  guard = { limit: async () => ({ success: true }) };
const dcr = vi.fn(guard.limit);
let mf: Miniflare, env: Env, db: D1Database, csrf: string;
beforeAll(async () => {
  mf = new Miniflare(
    convertV4MiniflareOptions({
      ...compatibility,
      modules: [
        {
          type: "ESModule",
          path: "oauth.mjs",
          contents: "export default {fetch(){return new Response()}}",
        },
      ],
      d1Databases: ["DB"],
    }),
  );
  db = (await mf.getD1Database("DB")) as unknown as D1Database;
  await migrate(db, "DB");
  for (const id of ["a", "b"])
    await db
      .prepare("INSERT INTO web_sessions VALUES(?,?,?)")
      .bind(await sha256Hex(id.repeat(64)), id, Date.now() + 600000)
      .run();
  csrf = await sha256Hex("csrf:" + sid);
  env = {
    DB: db,
    AUTH_PERIMETER: { limit: dcr },
    OWNER_GITHUB_ID: "1",
    GITHUB_CLIENT_ID: "local",
    GITHUB_CLIENT_SECRET: "fixture",
  } as unknown as Env;
});
afterAll(async () => {
  await mf.dispose();
});
function send(path: string, init: RequestInit = {}, bindings = env) {
  return gateway.fetch(new Request(origin + path, init), bindings, {
    waitUntil() {},
  } as unknown as ExecutionContext);
}
const account = (path: string, method = "GET", body?: unknown) =>
  send("/api/me/" + path, {
    method,
    headers: { cookie, origin, "X-CSRF-Token": csrf },
    body: JSON.stringify(body),
  });
const registration = (method = "none") => ({
  client_name: "示例",
  redirect_uris: [
    "http://127.0.0.1/connect",
    ...Array.from({ length: 12 }, (_, i) => "https://app.example/" + i),
  ],
  token_endpoint_auth_method: method,
});
const register = (data: unknown = registration()) =>
  send("/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
const json = async (r: Response) => {
  expect(r.ok, r.status + "").toBe(true);
  return r.json<any>();
};
const open = () => account("pairing", "PUT", { open: true });
const create = async () => {
  await open();
  return (await json(await register())).client_id as string;
};
it("rejects closed and expired DCR, consumes once under contention", async () => {
  expect((await register()).status).toBe(403);
  expect(
    (
      await send("/api/me/pairing", {
        method: "PUT",
        headers: { cookie, origin },
      })
    ).status,
  ).toBe(403);
  const { expires_at } = await json(await open());
  expect(expires_at - Date.now()).toBeGreaterThan(590000);
  expect(
    (await Promise.all([register(), register()])).map((r) => r.status).sort(),
  ).toEqual([201, 403]);
  expect((await register()).status).toBe(403);
  await open();
  await account("pairing", "PUT", { open: false });
  expect((await register()).status).toBe(403);
  await open();
  await db.exec("UPDATE oauth_pairing SET expires_at=1");
  expect((await register()).status).toBe(403);
});
async function authorize(
  client_id: string,
  extra: Record<string, string> = {},
  session = cookie,
  suffix = "",
) {
  return send(
    "/authorize?" +
      new URLSearchParams({
        client_id,
        redirect_uri,
        resource,
        scope: "mcp:use offline_access",
        response_type: "code",
        state: "abc",
        code_challenge_method: "S256",
        code_challenge: await s256(code_verifier),
        ...extra,
      }) +
      suffix,
    { headers: { cookie: session } },
  );
}
async function consent(client_id: string, extra: Record<string, string> = {}) {
  const res = await authorize(client_id, extra);
  expect(res.headers.get("Cache-Control")).toContain("no-transform");
  expect(res.headers.get("Content-Security-Policy")).toContain(
    "require-trusted-types-for 'script'",
  );
  expect(res.headers.get("X-Frame-Options")).toBe("DENY");
  expect(res.headers.get("Cross-Origin-Resource-Policy")).toBe("same-origin");
  expect(res.headers.get("Cross-Origin-Opener-Policy")).toBe(
    "same-origin-allow-popups",
  );
  expect(res.headers.get("Permissions-Policy")).toBe(
    "camera=(), geolocation=(), microphone=()",
  );
  expect(res.status).toBe(200);
  expect(res.headers.get("Content-Security-Policy")).toContain(
    "form-action 'none'",
  );
  expect(res.headers.get("Content-Security-Policy")).toContain(
    "frame-ancestors 'none'",
  );
  expect(res.headers.get("Content-Security-Policy")).not.toContain(
    "unsafe-inline",
  );
  const html = await res.text();
  expect(html).not.toMatch(/<style|<script(?![^>]*src=)|\s(?:style|on\w+)=/i);
  const value = html.match(/data-nonce="([\w-]+)"/)?.[1];
  if (!value) throw Error("Missing consent nonce");
  return value;
}
const decide = (nonce: string, decision = "allow", session = cookie) =>
  send("/authorize", {
    method: "POST",
    headers: { cookie: session, origin },
    body: new URLSearchParams({ nonce, decision }),
  });
async function issue(client_id: string, extra: Record<string, string> = {}) {
  const n = await consent(client_id, extra);
  const dest = new URL((await json(await decide(n))).redirectUrl);
  expect(dest.searchParams.get("iss")).toBe(origin);
  expect(dest.searchParams.get("state")).toBe("abc");
  return {
    client_id,
    redirect_uri,
    resource: extra.resource ?? resource,
    code_verifier,
    code: dest.searchParams.get("code")!,
    grant_type: "authorization_code",
  };
}
async function token(data: Record<string, string>, auth?: string, suffix = "") {
  const r = await send("/token", {
    method: "POST",
    headers: auth
      ? {
          Authorization: auth,
          "Content-Type": "application/x-www-form-urlencoded",
        }
      : { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(data) + suffix,
  });
  expect(r.headers.get("Cache-Control")).toContain("no-store");
  return r;
}
const ping = (
  value: string,
  path = "/mcp",
  headers: Record<string, string> = {},
) =>
  send(path, {
    method: "POST",
    headers: { Authorization: "Bearer " + value, ...headers },
    body: JSON.stringify({ id: 1, jsonrpc: "2.0", method: "ping" }),
  });
it("discovers AS and service PRM without D1, challenges even GET before 405", async () => {
  const empty = {} as Env;
  const preflight = await send(
    "/.well-known/oauth-protected-resource/mcp",
    {
      method: "OPTIONS",
      headers: {
        "Access-Control-Request-Headers": "MCP-Protocol-Version",
        Origin: origin,
      },
    },
    empty,
  );
  expect(preflight.status).toBe(204);
  expect(preflight.headers.get("Access-Control-Allow-Headers")).toContain(
    "MCP-Protocol-Version",
  );
  expect(
    await json(
      await send("/.well-known/oauth-authorization-server", {}, empty),
    ),
  ).toMatchObject({
    issuer: origin,
    code_challenge_methods_supported: ["S256"],
    scopes_supported: ["mcp:use", "offline_access"],
  });
  for (const path of ["/mcp", "/mcp/bilibili"]) {
    const prm = "/.well-known/oauth-protected-resource" + path;
    expect(await json(await send(prm, {}, empty))).toMatchObject({
      resource: origin + path,
      scopes_supported: ["mcp:use"],
    });
    for (const method of ["GET", "POST", "OPTIONS"]) {
      const res = await send(path, { method, headers: { Origin: origin } });
      if (method === "OPTIONS") {
        expect(res.status).toBe(204);
        continue;
      }
      expect(res.status).toBe(401);
      expect(res.headers.get("WWW-Authenticate")).toBe(
        'Bearer resource_metadata="' + origin + prm + '", scope="mcp:use"',
      );
      expect(res.headers.get("Access-Control-Expose-Headers")).toContain(
        "WWW-Authenticate",
      );
    }
  }
  for (const path of ["/mcp/oauth", "/mcp/c/not-found"])
    expect((await send(path)).status).toBe(404);
});
it("limits authentication, rejects untrusted callbacks and requires S256", async () => {
  dcr.mockResolvedValueOnce({ success: false });
  expect((await register()).status).toBe(429);
  await open();
  expect(
    (await register({ redirect_uris: ["http://127.0.0.1.example"] })).status,
  ).toBe(400);
  const id = await create();
  for (const res of [
    await authorize("unknown"),
    await authorize(id, { redirect_uri: "https://wrong.example" }),
    await authorize(id, {}, cookie, "&resource=more"),
  ]) {
    expect(res.status).toBe(400);
    expect(res.headers.has("Location")).toBe(false);
  }
  for (const extra of [
    { code_challenge_method: "plain" },
    { code_challenge: "" },
    { resource: origin + "/mcp?x" },
    { scope: "all" },
  ] as Record<string, string>[]) {
    const result = await authorize(id, extra);
    const url = new URL(result.headers.get("location")!);
    expect(url.searchParams.get("iss")).toBe(origin);
    expect(url.searchParams.has("error")).toBe(true);
  }
  const nonce = await consent(id);
  expect((await decide(nonce, "allow", other)).status).toBe(403);
  const denial = await json(await decide(nonce, "deny"));
  expect(denial.redirectUrl).toContain("error=access_denied");
  expect(new URL(denial.redirectUrl).searchParams.get("iss")).toBe(origin);
  expect((await decide(nonce)).status).toBe(403);
});
it("resumes via a tamper-resistant cookie through GitHub and cannot forward return_to", async () => {
  const id = await create();
  await db.exec("DELETE FROM oauth_requests");
  const start = await authorize(id, { return_to: "https://wrong.example" }, "");
  expect(await db.prepare("SELECT * FROM oauth_requests").first()).toBeNull();
  const state = new URL(start.headers.get("Location")!).searchParams.get(
    "state",
  );
  const loginCookie = start.headers.get("Set-Cookie")!.split(";")[0] ?? "";
  const cb = () =>
    send("/auth/github/callback?code=local&state=" + state, {
      headers: { cookie: loginCookie },
    });
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(Response.json({ access_token: "discard" }))
      .mockResolvedValueOnce(Response.json({ id: 1, login: "alice" })),
  );
  try {
    const done = await cb();
    const path = done.headers.get("Location")!;
    expect(path).toMatch(/^\/authorize\?/);
    expect(path).not.toContain("return_to");
    expect(
      (
        await send("/auth/github/callback?code=x&state=" + state, {
          headers: { cookie: loginCookie + "tampered" },
        })
      ).status,
    ).toBe(403);
    const session =
      done.headers
        .getSetCookie()
        .find((x) => x.startsWith("__Host-hub="))!
        .split(";")[0] ?? "";
    const resumed = await send(path, { headers: { cookie: session } });
    expect(await resumed.text()).toContain("请求接入你的");
  } finally {
    vi.unstubAllGlobals();
  }
});
it("atomically consumes codes, rotates refresh and revokes on replay", async () => {
  const client_id = await create(),
    params = await issue(client_id);
  for (const wrong of [
    { code_verifier: "z".repeat(64) },
    { redirect_uri: redirect_uri + "z" },
    { resource: origin + "/mcp/bilibili" },
    { client_id: await create() },
  ])
    expect((await token({ ...params, ...wrong })).status).toBe(400);
  expect((await token(params, undefined, "&resource=x")).status).toBe(400);
  const both = await Promise.all([token(params), token(params)]);
  expect(both.map((r) => r.status).sort()).toEqual([200, 400]);
  const t = await json(both.find((r) => r.ok)!);
  expect(t.expires_in).toBe(900);
  expect(t.access_token).toMatch(/^mcp_oat_/);
  expect(t.refresh_token).toMatch(/^mcp_ort_/);
  expect((await ping(t.access_token)).status).toBe(200);
  for (const path of ["/mcp/bilibili"])
    expect((await ping(t.access_token, path)).status).toBe(401);
  for (const value of [t.refresh_token, params.code])
    expect((await ping(value)).status).toBe(401);
  const refresh = {
    client_id,
    grant_type: "refresh_token",
    refresh_token: t.refresh_token,
    resource,
  };
  expect((await token({ ...refresh, scope: "mcp:use admin" })).status).toBe(
    400,
  );
  const rotated = await json(
    await token({ ...refresh, scope: "offline_access mcp:use" }),
  );
  expect(rotated.refresh_token).not.toBe(t.refresh_token);
  expect((await ping(rotated.access_token)).status).toBe(200);
  expect((await token(refresh)).status).toBe(400);
  expect((await ping(rotated.access_token)).status).toBe(401);
  expect(
    (await token({ ...refresh, refresh_token: rotated.refresh_token })).status,
  ).toBe(400);
});
it("concurrent refresh issues once and revokes the winner on replay", async () => {
  const client_id = await create();
  const t = await json(await token(await issue(client_id)));
  const params = {
    client_id,
    grant_type: "refresh_token",
    refresh_token: t.refresh_token,
    resource,
  };
  const results = await Promise.all([token(params), token(params)]);
  expect(results.map((r) => r.status).sort()).toEqual([200, 400]);
  const rotated = await json(results.find((r) => r.ok)!);
  expect((await ping(rotated.access_token)).status).toBe(401);
});
it.each(["client_secret_basic", "client_secret_post"])(
  "manual %s is owner-only with a write-only secret",
  async (method) => {
    const { client_id, client_secret } = await json(
      await account("clients", "POST", registration(method)),
    );
    expect(client_secret).toBeTruthy();
    expect(await (await account("clients")).text()).not.toContain(
      client_secret,
    );
    const params = await issue(client_id, {
      scope: "mcp:use",
      resource: origin + "/mcp",
    });
    expect((await token(params)).status).toBe(401);
    const res =
      method === "client_secret_basic"
        ? await token(params, "Basic " + btoa(client_id + ":" + client_secret))
        : await token({ ...params, client_secret });
    const t = await json(res);
    expect(t.refresh_token).toBeUndefined();
    expect((await ping(t.access_token, "/mcp")).status).toBe(200);
    expect((await account("clients/" + client_id, "DELETE")).status).toBe(204);
    expect((await ping(t.access_token, "/mcp")).status).toBe(401);
  },
);
it("revokes via account or RFC 7009 and cleans expired requests", async () => {
  const client_id = await create();
  for (const mode of ["account", "revoke"]) {
    const t = await json(await token(await issue(client_id)));
    if (mode === "account") {
      expect((await ping(t.access_token)).status).toBe(200);
      const grants = await json(await account("grants"));
      expect(grants).toMatchObject([
        { id: client_id, last_used_at: expect.any(Number) },
      ]);
      expect((await account("grants/" + grants[0].id, "DELETE")).status).toBe(
        204,
      );
    } else
      expect(
        (
          await send("/revoke", {
            method: "POST",
            body: new URLSearchParams({ client_id, token: t.refresh_token }),
          })
        ).status,
      ).toBe(200);
    expect((await ping(t.access_token)).status).toBe(401);
  }
  await db.exec("UPDATE oauth_requests SET expires_at=0");
  await cleanup(db);
  expect(await db.prepare("SELECT * FROM oauth_requests").first()).toBeNull();
});

it("reaps expired leases", async () => {
  await db.exec(
    "INSERT INTO leases(key,holder,expires_at) VALUES('example','holder',0)",
  );
  await cleanup(db);
  expect(await db.prepare("SELECT * FROM leases").first()).toBeNull();
});

it("revokes all resources and token families of only the selected garden client", async () => {
  const id = await create(),
    otherId = await create();
  const grant = async (client: string, url = resource) =>
    json(await token(await issue(client, { resource: url })));
  const a = await grant(id),
    b = await grant(id, resource + "/bilibili"),
    c = await grant(id),
    other = await grant(otherId);
  const pending = await issue(id);
  const rows = await json(await account("grants"));
  expect(rows.filter((g: { id: string }) => g.id === id)).toHaveLength(1);
  expect((await ping(b.access_token, "/mcp/bilibili")).status).toBe(200);
  expect((await account("grants/" + id, "DELETE")).status).toBe(204);
  expect((await token(pending)).status).toBe(400);
  for (const t of [a, b, c]) {
    expect(
      (await ping(t.access_token, t === b ? "/mcp/bilibili" : "/mcp")).status,
    ).toBe(401);
    expect(
      (
        await token({
          client_id: id,
          grant_type: "refresh_token",
          refresh_token: t.refresh_token,
          resource: t === b ? resource + "/bilibili" : resource,
        })
      ).status,
    ).toBe(400);
  }
  expect((await ping(other.access_token)).status).toBe(200);
  expect(
    (
      await token({
        client_id: otherId,
        grant_type: "refresh_token",
        refresh_token: other.refresh_token,
        resource,
      })
    ).status,
  ).toBe(200);
  expect(
    await db
      .prepare("SELECT id FROM oauth_grants WHERE client_id=?")
      .bind(id)
      .first(),
  ).toBeNull();
});
it("shows exact endpoint and duration without an account in consent", async () => {
  const id = await create();
  for (const [extra, name, prefix, amount, unit] of [
    [{}, "全部工具", "最长 ", "90", "天 · 可离线续期"],
    [
      { scope: "mcp:use", resource: resource + "/bilibili" },
      "哔哩哔哩",
      "",
      "15",
      "分钟 · 不可续期",
    ],
  ] as const) {
    const html = decodeURIComponent(await (await authorize(id, extra)).text());
    expect(html).toContain('data-value="' + name + '"');
    expect(html).toContain(
      '<span data-value="' +
        prefix +
        '"></span><code id="amount" data-value="' +
        amount +
        '"></code> <span id="unit" data-value="' +
        unit +
        '"></span>',
    );
    expect(html).toContain('data-value="127.0.0.1:52221"');
    expect(html).not.toContain("当前账号");
  }
});

it("confines each issued credential to exactly its requested MCP resource", async () => {
  const id = await create(),
    paths = ["/mcp", ...services.map((s) => "/mcp/" + s.slug)];
  for (const path of paths) {
    const t = await json(
      await token(await issue(id, { resource: origin + path })),
    );
    for (const target of paths)
      expect(
        (await ping(t.access_token, target)).status,
        path + " -> " + target,
      ).toBe(path === target ? 200 : 401);
  }
}, 30000);
