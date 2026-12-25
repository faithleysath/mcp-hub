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
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    return res;
  };
  return { db, send };
}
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
