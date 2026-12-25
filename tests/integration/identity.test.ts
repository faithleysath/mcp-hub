import { consentCsp, pageHeaders, publicCsp } from "../../shared/security";
import { TooLarge } from "../../shared/crypto";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { it, expect, vi, afterEach } from "vitest";
import gateway, { type Env } from "../../gateway/router";
import { sha256Hex as digest } from "../../shared/crypto";
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const origin = "https://mcp.isok.dev";
function setup(owner = "88") {
  const db = new DatabaseSync(":memory:");
  db.exec(
    ["0001_init", "0002_phase3", "0003_garden_cleanup"]
      .map((name) =>
        readFileSync("gateway/migrations/" + name + ".sql", "utf8"),
      )
      .join("\n"),
  );
  const ok = { limit: async () => ({ success: true }) };
  const env = {
    DB: {
      prepare(q: string) {
        return {
          bind(...args: (string | number)[]) {
            const s = db.prepare(q);
            return {
              first: async () => s.get(...args),
              all: async () => ({ results: s.all(...args) }),
              run: async () => s.run(...args),
            };
          },
        };
      },
      batch: (list: any[]) => Promise.all(list.map((x) => x.all())),
    },
    OWNER_GITHUB_ID: owner,
    GITHUB_CLIENT_ID: "client",
    GITHUB_CLIENT_SECRET: "fixture",
    AUTH_PERIMETER: ok,
  } as unknown as Env;
  const send = async (path: string, init: RequestInit = {}) => {
    const res = await gateway.fetch(new Request(origin + path, init), env, {
      waitUntil: () => {},
    } as unknown as ExecutionContext);
    if (path.startsWith("/auth/github") && res.status >= 400) {
      await checkError(res);
    } else expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    return res;
  };
  return { db, send, env };
}
async function checkError(res: Response) {
  expect(res.headers.get("Content-Type")).toContain("text/html");
  expect(res.headers.get("Cache-Control")).toBe(
    "private, no-store, no-transform",
  );
  expect(res.headers.get("Content-Security-Policy")).toBe(consentCsp);
  for (const [key, value] of Object.entries(pageHeaders))
    expect(res.headers.get(key)).toBe(value);
  const html = await res.text();
  expect(html).toContain("这次没有接上");
  expect(html).toContain('href="/account">返回我的空间');
  expect(html).not.toMatch(
    /MiXeD|discard|private-marker|<script|<style| style=| on\w+=/,
  );
}

it.each([429, 413, 503])(
  "isolates GET errors %i from API and POST",
  async (status) => {
    const { env } = setup();
    env.AUTH_PERIMETER.limit = async () => {
      if (status === 429) return { success: false };
      throw status === 413 ? new TooLarge() : Error("private-marker");
    };
    const get = (path: string, method = "GET") =>
      gateway.fetch(
        new Request(origin + path, { method }),
        env,
        {} as ExecutionContext,
      );
    for (const path of [
      "/auth/github",
      "/auth/github/callback",
      "/authorize",
    ]) {
      const res = await get(path + "?state=private-marker");
      expect(res.status).toBe(status);
      await checkError(res);
    }
    for (const res of [
      await get("/authorize", "POST"),
      await get("/api/me"),
      await get("/mcp/unknown"),
      await gateway.fetch(
        new Request("https://dl.isok.dev/auth/github"),
        env,
        {} as ExecutionContext,
      ),
    ]) {
      expect(res.headers.get("Content-Type") ?? "").not.toContain("html");
      expect(await res.text()).not.toContain("这次没有接上");
    }
  },
);

it("renders overlong requests and protects the asset fallback", async () => {
  const { env } = setup();
  const get = (path: string) =>
    gateway.fetch(new Request(origin + path), env, {} as ExecutionContext);
  const long = await get("/authorize?state=" + "private-marker".repeat(650));
  expect(long.status).toBe(400);
  await checkError(long);
  env.ASSETS = {
    fetch: async () =>
      new Response("missing", {
        status: 404,
        headers: { "Content-Type": "text/html" },
      }),
  } as unknown as Fetcher;
  const res = await get("/nonexistent");
  expect(res.status).toBe(404);
  expect(await res.text()).toBe("missing");
  expect(res.headers.get("Cache-Control")).toBe(
    "public, no-transform, max-age=0, must-revalidate",
  );
  expect(res.headers.get("Content-Security-Policy")).toBe(publicCsp);
  for (const [key, value] of Object.entries(pageHeaders))
    expect(res.headers.get(key)).toBe(value);
});

it.each(["", "89", "088", "88.0", "88 ", "88"])(
  "admits only the exact configured GitHub ID: %s",
  async (owner) => {
    const { send, db } = setup(owner),
      http = owner === "88" ? 303 : 403;
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(Response.json({ access_token: "discard" }))
        .mockResolvedValueOnce(Response.json({ id: 88, login: "MiXeD" })),
    );
    const start = await send("/auth/github");
    const state = new URL(start.headers.get("Location")!).searchParams.get(
      "state",
    );
    const cookie = start.headers.get("Set-Cookie")!.split(";")[0];
    const done = await send("/auth/github/callback?code=x&state=" + state, {
      headers: { cookie },
    });
    expect(done.status).toBe(http);
    if (http === 403)
      expect(db.prepare("SELECT * FROM web_sessions").get()).toBeUndefined();
  },
);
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
  expect(done.headers.get("Location")).toBe("/account");
  for (const [, init] of gh.mock.calls) expect(init.redirect).toBe("manual");
  const sid = done.headers
    .getSetCookie()
    .find((x) => x.startsWith("__Host-hub="))!;
  expect(sid).toMatch(/Secure; HttpOnly; SameSite=Lax; Path=\//);
  expect(db.prepare("SELECT * FROM web_sessions").get()?.session_hash).toBe(
    await digest(sid.split(";")[0].split("=")[1]),
  );
  const headers = { cookie: sid.split(";")[0], origin };
  const me = await send("/api/me", { headers });
  const { login, csrf } = await me.json<{ login: string; csrf: string }>();
  expect(login).toBe("me");
  expect((await send("/auth/logout", { method: "POST", headers })).status).toBe(
    403,
  );
  expect(
    (
      await send("/auth/logout", {
        method: "POST",
        headers: { ...headers, "X-CSRF-Token": csrf },
      })
    ).status,
  ).toBe(204);
  expect((await send("/api/me", { headers })).status).toBe(401);
});
