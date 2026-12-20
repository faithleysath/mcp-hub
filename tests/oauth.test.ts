import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { registerHooks } from "node:module";
import { it, expect, vi, afterEach, afterAll } from "vitest";
import gateway, { UserDO, type Env } from "../apps/gateway";
import { digest } from "../apps/gateway/feedback";
const hooks = registerHooks({
  resolve(spec, ctx, next) {
    if (spec === "cloudflare:workers")
      return {
        shortCircuit: true,
        url: "data:text/javascript,export class WorkerEntrypoint {}",
      };
    return next(spec, ctx);
  },
});
afterAll(() => hooks.deregister());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const origin = "https://mcp.isok.dev",
  mount = "/mcp/me/bilibili",
  resource = origin + mount;
function setup() {
  vi.stubGlobal("Cloudflare", {
    compatibilityFlags: { global_fetch_strictly_public: true },
  });
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync("apps/gateway/migrations/0001_identity.sql", "utf8"));
  db.exec(readFileSync("apps/gateway/migrations/0002_user_packs.sql", "utf8"));
  const keys = new Map<string, string>();
  const ok = { limit: async () => ({ success: true }) };
  const usage = vi.fn();
  const storage = {
    transactionSync: (fn: () => unknown) => fn(),
    sql: {
      exec(q: string, ...args: string[]) {
        const rows = db.prepare(q).all(...args);
        return { toArray: () => rows };
      },
    },
  };
  const user = new UserDO({ storage } as unknown as DurableObjectState);
  const env = {
    DB: {
      prepare(q: string) {
        return {
          bind(...args: string[]) {
            const s = db.prepare(q);
            return {
              first: async () => s.get(...args),
              all: async () => ({ results: s.all(...args) }),
              run: async () => s.run(...args),
            };
          },
        };
      },
      batch: (list: any[]) => Promise.all(list.map((x) => x.run())),
    },
    USERS: {
      idFromName: (x: string) => x,
      get: () => ({
        fetch: (url: string, init: RequestInit) =>
          user.fetch(new Request(url, init)),
      }),
    },
    OAUTH_KV: {
      async get(k: string, o: any) {
        const v = keys.get(k) ?? null;
        return v && (o === "json" || o?.type === "json") ? JSON.parse(v) : v;
      },
      async put(k: string, v: string) {
        keys.set(k, v);
      },
      async delete(k: string) {
        keys.delete(k);
      },
      async list({ prefix }: { prefix: string }) {
        return {
          list_complete: true,
          keys: [...keys.keys()]
            .filter((k) => k.startsWith(prefix))
            .map((name) => ({ name })),
        };
      },
    },
    GITHUB_CLIENT_ID: "client",
    GITHUB_CLIENT_SECRET: "fixture",
    AUTH_MINUTE: ok,
    LOGIN_MINUTE: ok,
    REGISTER_MINUTE: ok,
    EVENTS: { writeDataPoint: usage },
    BILIBILI_ORIGIN_KEY: "fixture",
  } as unknown as Env;
  const send = async (path: string, init: RequestInit = {}) => {
    const res = await gateway.fetch(new Request(origin + path, init), env, {
      waitUntil: () => {},
    } as unknown as ExecutionContext);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    return res;
  };
  return { db, keys, env, send, usage };
}
it("protects resource before MCP and publishes matching metadata", async () => {
  const { send } = setup();
  const r = await send(mount);
  expect(r.status).toBe(401);
  const path = "/.well-known/oauth-protected-resource" + mount;
  expect(r.headers.get("WWW-Authenticate")).toContain(origin + path);
  expect(await (await send(path)).json()).toMatchObject({
    resource,
    authorization_servers: [origin],
  });
  expect(
    await (await send("/.well-known/oauth-authorization-server")).json(),
  ).toMatchObject({
    issuer: origin,
    protected_resources: [
      "tomato-novel",
      "bilibili",
      "netease-music",
      "pack",
      "private",
      "bilibili-personal",
    ].map((k) => origin + "/mcp/me/" + k),
    token_endpoint_auth_methods_supported: ["none"],
    code_challenge_methods_supported: ["S256"],
    registration_endpoint: origin + "/oauth/register",
    client_id_metadata_document_supported: true,
  });
  expect((await send("/mcp/code")).status).toBe(404);
  for (const key of ["starter-v1"]) {
    for (const prefix of ["", "/.well-known/oauth-protected-resource"])
      expect((await send(prefix + "/mcp/me/" + key)).status).toBe(404);
  }
  for (const key of ["tomato-novel", "bilibili", "netease-music", "pack"]) {
    const path = "/mcp/me/" + key,
      metadata = "/.well-known/oauth-protected-resource" + path;
    expect(await (await send(metadata)).json()).toMatchObject({
      resource: origin + path,
      scopes_supported: ["mcp:" + key + ":read"],
    });
    for (const authorization of ["", "Bearer unknown:unknown:unknown"]) {
      const res = await send(path, {
        method: "POST",
        headers: { authorization },
      });
      expect(res.status).toBe(401);
      expect(res.headers.get("WWW-Authenticate")).toContain(origin + metadata);
    }
  }
});
it("checks pack session, csrf, bounded selection and atomic revisions", async () => {
  const { send, db } = setup(),
    path = "/api/me/pack",
    sid = "a".repeat(64);
  db.prepare(
    "INSERT INTO users(id,github_id,github_login,created_at) VALUES('u',1,'test',0)",
  ).run();
  db.prepare("INSERT INTO web_sessions VALUES(?,?,?)").run(
    await digest(sid),
    "u",
    Date.now() + 60000,
  );
  for (const method of ["GET", "PUT"])
    expect((await send(path, { method })).status).toBe(401);
  const cookie = "__Host-hub=" + sid;
  const { csrf } = await (
    await send("/api/me", { headers: { cookie } })
  ).json<any>();
  const headers = { cookie, origin, "X-CSRF-Token": csrf };
  const get = async () => (await send(path, { headers })).json<any>();
  const initial = await get();
  expect(initial.revision).toBe(1);
  expect(initial.choices).toHaveLength(51);
  const names = initial.choices.map((t: any) => t.name);
  const put = (tools: unknown, h = headers) =>
    send(path, { method: "PUT", headers: h, body: JSON.stringify({ tools }) });
  expect(
    (
      await put(names.slice(0, 1), {
        ...headers,
        origin: "https://example.org",
      })
    ).status,
  ).toBe(403);
  expect(
    (await put(names.slice(0, 1), { ...headers, "X-CSRF-Token": "bad" }))
      .status,
  ).toBe(403);
  for (const bad of [
    [],
    null,
    ["submit_feedback"],
    [names[0], "unknown"],
    names.slice(0, 31),
  ])
    expect((await put(bad)).status).toBe(400);
  expect((await put(["x".repeat(8192)])).status).toBe(413);
  expect(await (await put([names[0], names[0]])).json()).toEqual({
    revision: 2,
    tools: [names[0]],
  });
  expect((await put(names.slice(0, 30))).status).toBe(200);
  expect(await get()).toMatchObject({ revision: 3, tools: names.slice(0, 30) });
});
it("binds GitHub callback to browser; keeps only hash and stable numeric identity", async () => {
  const { send, db } = setup();
  const gh = vi
    .fn()
    .mockResolvedValueOnce(Response.redirect("https://example.org/"))
    .mockResolvedValueOnce(Response.json({ access_token: "discard-me" }))
    .mockResolvedValueOnce(Response.redirect("https://example.org/"))
    .mockResolvedValueOnce(Response.json({ access_token: "discard-me" }))
    .mockResolvedValueOnce(Response.json({ id: 88, login: "me" }));
  vi.stubGlobal("fetch", gh);
  const start = await send("/auth/github");
  const state = new URL(start.headers.get("Location")!).searchParams.get(
    "state",
  );
  const cookie = start.headers.get("Set-Cookie")!.split(";")[0];
  const cb = (s: string) =>
    send(
      "/auth/github/callback?code=x&iss=https%3A%2F%2Fgithub.com%2Flogin%2Foauth&state=" +
        s,
      { headers: { cookie } },
    );
  expect((await cb("wrong")).status).toBe(403);
  expect(gh).not.toHaveBeenCalled();
  expect((await cb(state!)).status).toBe(502);
  expect(gh).toHaveBeenCalledTimes(1);
  expect((await cb(state!)).status).toBe(502);
  expect(gh).toHaveBeenCalledTimes(3);
  expect(db.prepare("SELECT * FROM web_sessions").get()).toBeUndefined();
  const done = await cb(state!);
  expect(done.status).toBe(303);
  for (const [, init] of gh.mock.calls) expect(init.redirect).toBe("manual");
  const sid = done.headers
    .getSetCookie()
    .find((x) => x.startsWith("__Host-hub="))!;
  expect(sid).toMatch(/Secure; HttpOnly; SameSite=Lax; Path=\//);
  expect(db.prepare("SELECT * FROM users").get()?.github_id).toBe(88);
  expect(db.prepare("SELECT * FROM web_sessions").get()?.session_hash).toBe(
    await digest(sid.split(";")[0].split("=")[1]),
  );
});
it("exercises real provider, PKCE, grant isolation, fail-closed and replay across stale KV", async () => {
  const { send, db, env, keys, usage } = setup();
  const sid = "a".repeat(64),
    other = "b".repeat(64);
  for (const [i, s] of [sid, other].entries()) {
    db.prepare(
      "INSERT INTO users(id,github_id,github_login,created_at) VALUES(?,?,?,0)",
    ).run("user" + i, i + 1, "test");
    db.prepare("INSERT INTO web_sessions VALUES(?,?,?)").run(
      await digest(s),
      "user" + i,
      Date.now() + 60000,
    );
  }
  const headers = { cookie: "__Host-hub=" + sid, origin };
  const client = (uri: string) =>
    send("/oauth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "demo",
        redirect_uris: [uri],
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
      }),
    });
  const redirect_uri = "https://example.org/cb";
  expect((await client("http://unsafe.example/cb")).status).toBe(400);
  const registration = await client(redirect_uri);
  const { client_id } = await registration.json<any>();
  expect(client_id).toBeTruthy();
  const verifier = "v".repeat(48);
  const code_challenge = createHash("sha256")
    .update(verifier)
    .digest("base64url");
  const base = { client_id, resource, redirect_uri };
  const path =
    "/oauth/authorize?" +
    new URLSearchParams({
      ...base,
      response_type: "code",
      state: "abc",
      code_challenge,
      code_challenge_method: "S256",
      scope: "mcp:bilibili:read",
    });
  expect((await send(path.replace("S256", "plain"), { headers })).status).toBe(
    400,
  );
  expect(
    (await send(path.replace("example.org", "evil.example"), { headers }))
      .status,
  ).toBe(400);
  const page = await send(path, { headers });
  const consent = (await page.text()).match(
    /name="consent" value="([^"]+)"/,
  )?.[1];
  expect(consent).toBeTruthy();
  expect((await send(path, { method: "POST", headers })).status).toBe(403);
  const approved = await send(path, {
    method: "POST",
    headers,
    body: new URLSearchParams({ consent: consent! }),
  });
  const code = new URL(approved.headers.get("Location")!).searchParams.get(
    "code",
  )!;
  const exchange = (data: Record<string, string>) =>
    send("/oauth/token", {
      method: "POST",
      body: new URLSearchParams({ client_id, resource, ...data }),
    });
  const form = {
    ...base,
    code,
    code_verifier: verifier,
    grant_type: "authorization_code",
  };
  for (const bad of [
    { code_verifier: "x".repeat(48) },
    { resource: origin },
    { resource: origin + "/mcp/me/pack" },
    { redirect_uri: origin },
  ])
    expect((await exchange({ ...form, ...bad })).status).toBe(400);
  const stale = new Map(keys);
  const pair = await (await exchange(form)).json<any>();
  expect(pair.access_token).toBeTruthy();
  const issued = new Map(keys);
  stale.forEach((v, k) => keys.set(k, v));
  expect((await exchange(form)).status).toBe(400);
  issued.forEach((v, k) => keys.set(k, v));
  const refresh = {
    grant_type: "refresh_token",
    refresh_token: pair.refresh_token,
  };
  expect((await exchange({ ...refresh, resource: origin })).status).toBe(400);
  expect(
    (await exchange({ ...refresh, resource: origin + "/mcp/me/pack" })).status,
  ).toBe(400);
  const rotated = await (await exchange(refresh)).json<any>();
  expect(rotated.refresh_token).toBeTruthy();
  const call = () =>
    send(mount, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + rotated.access_token,
        cookie: headers.cookie,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        method: "tools/call",
        id: 1,
        params: { name: "bili_video" },
      }),
    });
  for (const key of [
    "pack",
    "tomato-novel",
    "netease-music",
    "private",
    "bilibili-personal",
  ]) {
    const res = await send("/mcp/me/" + key, {
      headers: { Authorization: "Bearer " + rotated.access_token },
    });
    expect(res.status).toBe(401);
    expect(res.headers.get("WWW-Authenticate")).toContain("/mcp/me/" + key);
  }
  const logs = vi.spyOn(console, "warn");
  const remote = vi.fn(async () =>
    Response.json({ jsonrpc: "2.0", id: 1, result: { content: [] } }),
  );
  vi.stubGlobal("fetch", remote);
  const cache = vi.fn();
  vi.stubGlobal("caches", { default: { match: cache, put: cache } });
  expect((await call()).status).toBe(200);
  expect(remote).toHaveBeenCalledOnce();
  expect(JSON.stringify([remote.mock.calls, logs.mock.calls])).not.toContain(
    rotated.access_token,
  );
  expect(JSON.stringify(remote.mock.calls)).not.toContain(sid);
  expect(usage).not.toHaveBeenCalled();
  expect(cache).not.toHaveBeenCalled();
  const key = [...keys.keys()].find(
    (k) =>
      k.startsWith("token:") &&
      k.endsWith(
        createHash("sha256").update(rotated.access_token).digest("hex"),
      ),
  )!;
  const raw = keys.get(key)!;
  keys.set(key, JSON.stringify({ ...JSON.parse(raw), scope: [] }));
  expect((await call()).status).toBe(403);
  keys.set(key, JSON.stringify({ ...JSON.parse(raw), audience: origin }));
  expect((await call()).status).toBe(401);
  keys.set(key, raw);
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 901000);
  expect((await call()).status).toBe(401);
  clock.mockRestore();
  db.exec("UPDATE quota SET used=240 WHERE period=10");
  expect((await call()).status).toBe(429);
  const saved = env.USERS;
  env.USERS = {} as DurableObjectNamespace;
  expect((await call()).status).toBe(503);
  env.USERS = saved;
  const me = async (s: string) =>
    (
      await send("/api/me", { headers: { cookie: "__Host-hub=" + s } })
    ).json<any>();
  const list = "/api/me/grants";
  const [grant] = await (await send(list, { headers })).json<any>();
  const del = list + "/" + grant.id;
  const b = {
    origin,
    cookie: "__Host-hub=" + other,
    "X-CSRF-Token": (await me(other)).csrf,
  };
  expect(await (await send(list, { headers: b })).json()).toEqual([]);
  expect((await send(del, { headers: b, method: "DELETE" })).status).toBe(404);
  expect((await send(del, { headers, method: "DELETE" })).status).toBe(403);
  expect((await send("/auth/logout", { headers, method: "POST" })).status).toBe(
    403,
  );
  db.exec("UPDATE quota SET used=0");
  const packPath = path.replaceAll("bilibili", "pack");
  const consentPage = await (await send(packPath, { headers })).text();
  expect(consentPage).toContain("个人组合包");
  const approval = await send(packPath, {
    method: "POST",
    headers,
    body: new URLSearchParams({
      consent: consentPage.match(/name="consent" value="([^"]+)"/)![1],
    }),
  });
  const packPair = await (
    await exchange({
      ...form,
      resource: origin + "/mcp/me/pack",
      code: new URL(approval.headers.get("Location")!).searchParams.get(
        "code",
      )!,
    })
  ).json<any>();
  const packList = async () =>
    send("/mcp/me/pack", {
      method: "POST",
      headers: { Authorization: "Bearer " + packPair.access_token },
      body: JSON.stringify({ id: 1, jsonrpc: "2.0", method: "tools/list" }),
    });
  expect((await (await packList()).json<any>()).result.tools).toHaveLength(5);
  const valid = { ...headers, "X-CSRF-Token": (await me(sid)).csrf };
  const music = "netease_music__netease_search";
  const names = [
    "tomato_novel__get_chapter_digest",
    "bilibili__bili_frames",
    music,
  ];
  expect(
    (
      await send("/api/me/pack", {
        method: "PUT",
        headers: valid,
        body: JSON.stringify({ tools: names }),
      })
    ).status,
  ).toBe(200);
  expect(
    (await (await packList()).json<any>()).result.tools.map((t: any) => t.name),
  ).toEqual(names);
  const actors: string[] = [];
  env.IP_SALT = "test";
  env.LEDGER = {
    idFromName: () => 1,
    get: () => ({
      fetch: async (url: string, init: RequestInit) => {
        const data = JSON.parse(String(init.body));
        if (data.ip) actors.push(data.ip);
        if (url.endsWith("/media")) return Response.json({ ok: true });
        return Response.json(
          data.content
            ? {
                value: { source: "ai", item_id: data.item_id },
                expires: Date.now() + 60000,
              }
            : {},
        );
      },
    }),
  } as unknown as DurableObjectNamespace;
  const chapter = vi.fn(async (r: Request) =>
    Response.json(
      {
        jsonrpc: "2.0",
        id: 1,
        result: {
          content: [{ type: "text", text: "chapter" }],
          structuredContent: {
            item_id: "123456",
            content: "chapter",
            content_decrypted: true,
          },
        },
      },
      { headers: { "X-MCP-Outcome": "ok" } },
    ),
  );
  env.TOMATO_NOVEL = { fetch: chapter } as unknown as Fetcher;
  for (const name of names) {
    if (name === music)
      remote.mockResolvedValueOnce(
        Response.json({ code: 200, result: { songCount: 0 } }),
      );
    const reply = await send("/mcp/me/pack", {
      method: "POST",
      headers: { ...headers, Authorization: "Bearer " + packPair.access_token },
      body: JSON.stringify({
        id: 1,
        jsonrpc: "2.0",
        method: "tools/call",
        params: {
          name,
          arguments: name === music ? { query: "demo" } : { item_id: "123456" },
        },
      }),
    });
    const msg = await reply.json<any>();
    expect(msg.result.isError).not.toBe(true);
    if (name === music)
      expect(msg.result.structuredContent.results).toEqual([]);
    if (name === names[0])
      expect(msg.result.structuredContent.source).toBe("ai");
  }
  const actor = await digest("test:user:user0");
  expect(actors).toEqual([actor, actor]);
  expect(chapter).toHaveBeenCalledOnce();
  for (const key of ["Cookie", "Authorization"])
    expect(chapter.mock.calls[0][0].headers.has(key)).toBe(false);
  expect(JSON.stringify(remote.mock.calls)).not.toContain(
    packPair.access_token,
  );
  expect(JSON.stringify(remote.mock.calls)).not.toContain(sid);
  expect(cache).not.toHaveBeenCalled();
  expect(usage).not.toHaveBeenCalled();
  const snapshot = new Map(keys);
  expect((await send(del, { headers: valid, method: "DELETE" })).status).toBe(
    204,
  );
  expect([...keys.keys()].filter((x) => x.startsWith("grant:"))).toHaveLength(
    1,
  );
  expect((await packList()).status).toBe(200);
  snapshot.forEach((v, k) => keys.set(k, v));
  expect((await call()).status).toBe(401);
  expect(
    (await exchange({ ...refresh, refresh_token: rotated.refresh_token }))
      .status,
  ).toBe(400);
  expect(
    (await send("/auth/logout", { headers: valid, method: "POST" })).status,
  ).toBe(204);
});
