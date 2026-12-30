import { it, expect, vi, afterEach } from "vitest";
import { createHash } from "node:crypto";
import { fixture } from "../unit/db";
import { migrations } from "../migrations";
import { platform } from "../../gateway/account/routes";
import { account } from "../../gateway/adapters/netease-music/account";
import type { Env } from "../../gateway/env";
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
afterEach(() => vi.unstubAllGlobals());
it("drives owner QR, session fences, cancellation, cookie replacement and local disconnect", async () => {
  const main = fixture(),
    music = fixture(),
    tomato = fixture();
  music.db.exec(migrations("NETEASE_DB").join("\n"));
  const env = {
    DB: main.DB,
    NETEASE_DB: music.DB,
    TOMATO_DB: tomato.DB,
    CREDENTIAL_ENC_KEY: Buffer.alloc(32, 8).toString("base64"),
    AUTH_PERIMETER: { limit: async () => ({ success: true }) },
  } as unknown as Env;
  const origin = "https://mcp.isok.dev",
    a = "a".repeat(64),
    b = "b".repeat(64);
  for (const sid of [a, b])
    main.db
      .prepare("INSERT INTO web_sessions VALUES(?,?,?)")
      .run(sha(sid), "owner", Date.now() + 60000);
  let code = 801,
    uid = 9;
  const upstream = vi.fn(async (input: string) => {
    const path = new URL(input).pathname;
    if (path.endsWith("/unikey"))
      return Response.json({ code: 200, unikey: "synthetic-qr" });
    if (path.endsWith("/client/login"))
      return Response.json(
        { code },
        { headers: { "Set-Cookie": "MUSIC_U=synthetic-test-session; Path=/" } },
      );
    if (path.endsWith("/account/get"))
      return Response.json({
        code: 200,
        profile: { userId: uid, nickname: null, vipType: 1 },
      });
    throw Error("unexpected request");
  });
  vi.stubGlobal("fetch", upstream);
  function request(
    path: string,
    body?: object,
    sid = a,
    csrf = sha("csrf:" + sid),
    method = body ? "POST" : "GET",
  ) {
    return platform(
      new Request(origin + "/api/me/apps/netease-music" + path, {
        method,
        headers: {
          Origin: origin,
          Cookie: "__Host-hub=" + sid,
          "X-CSRF-Token": csrf,
          "Content-Type": "application/json",
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
      env,
    );
  }
  const start = async () => {
    const res = await request("/start", { method: "qr" });
    expect(res.status).toBe(200);
    const qr = await res.json<{
      size: number;
      matrix: boolean[][];
      attempt_id: string;
    }>();
    expect(qr.matrix.length).toBe(qr.size);
    expect(JSON.stringify(qr)).not.toContain("synthetic-qr");
    return qr.attempt_id;
  };
  const poll = async (attempt_id: string, sid = a) => {
    main.db
      .prepare("UPDATE app_auth_sessions SET next_poll_at=0 WHERE attempt_id=?")
      .run(attempt_id);
    return (await request("/poll", { attempt_id }, sid)).json();
  };
  try {
    expect((await request("/status", undefined, "c".repeat(64))).status).toBe(
      401,
    );
    expect((await request("/start", { method: "qr" }, a, "bad")).status).toBe(
      403,
    );
    expect(await (await request("/status")).json()).toMatchObject({
      methods: ["qr", "cookie"],
      upstream_logout: false,
      limits: { cookie_max_chars: 16384, password_max_chars: 0 },
    });
    const id = await start();
    expect(await poll(id, b)).toMatchObject({ status: "expired" });
    expect(await poll(id)).toMatchObject({ status: "new" });
    code = 802;
    expect(await poll(id)).toMatchObject({ status: "scanned" });
    code = 803;
    expect(await poll(id)).toMatchObject({
      status: "confirmed",
      account: { auth_method: "qr", account_id: "9" },
    });
    const first = await account(env).port.current();
    expect(
      (
        await request("/submit", {
          method: "cookie",
          cookie: "missing=" + "x".repeat(24),
        })
      ).status,
    ).toBe(422);
    expect((await account(env).port.current())?.binding_epoch).toBe(
      first?.binding_epoch,
    );
    for (const [value, status] of [
      [800, "expired"],
      [8821, "failed"],
    ] as const) {
      code = value;
      expect(await poll(await start())).toMatchObject({
        status,
        account: null,
      });
    }
    const old = await start(),
      active = await start();
    expect(await poll(old)).toMatchObject({
      error_code: "SUPERSEDED_BY_NEWER_LOGIN",
    });
    expect(
      (
        await request(
          "/poll?attempt_id=" + active,
          undefined,
          a,
          undefined,
          "DELETE",
        )
      ).status,
    ).toBe(200);
    expect(await poll(active)).toMatchObject({ status: "failed" });
    const pending = await start();
    uid = 10;
    expect(
      await (
        await request("/submit", {
          method: "cookie",
          cookie: "MUSIC_U=synthetic-other-identity",
        })
      ).json(),
    ).toMatchObject({ account: { auth_method: "cookie", account_id: "10" } });
    expect(await poll(pending)).toMatchObject({
      error_code: "SUPERSEDED_BY_NEWER_LOGIN",
    });
    expect(await poll(id)).toMatchObject({ status: "failed", account: null });
    expect(await (await request("/verify", {})).json()).toMatchObject({
      account: { connected: true },
    });
    expect(
      await (await request("", undefined, a, undefined, "DELETE")).json(),
    ).toMatchObject({ upstream_logout: "not_requested" });
    expect(await account(env).port.current()).toBeNull();
    expect(tomato.db.prepare("SELECT * FROM app_accounts").all()).toEqual([]);
  } finally {
    for (const f of [main, music, tomato]) f.db.close();
  }
});
