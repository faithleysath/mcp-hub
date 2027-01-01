import { manifest } from "../../servers/tomato-novel/manifest";
import { migrate } from "../migrations";
import { it, expect, beforeAll, afterAll } from "vitest";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { createHash, randomBytes, createCipheriv } from "node:crypto";
import { compatibility } from "./harness";
import router from "../../gateway/router";
import { fixture as dbFixture } from "../unit/db";
import type { Env } from "../../gateway/env";

const origin = "https://mcp.isok.dev";
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const sidA = "a".repeat(64);
const sidB = "b".repeat(64);
const csrfA = sha("csrf:" + sidA);
const csrfB = sha("csrf:" + sidB);

const QR_TOKEN = "live-style-qr-token-abc123";
const GOOD_COOKIE =
  "sessionid=manual-good-cookie-secret-12345; passport_csrf_token=manual-csrf-123";
const CHAPTER_SENTENCE = "剑气长城头宁姚与萧炎并肩看雪独特标记句甲乙丙丁";

const KEY_B64 = (() => {
  const master = Buffer.from("ac25c67ddd8f38c1b37a2348828e222e", "hex");
  const iv = Buffer.alloc(16, 11);
  const c = createCipheriv("aes-128-cbc", master, iv);
  return Buffer.concat([
    iv,
    c.update(Buffer.from("abcdef0123456789")),
    c.final(),
  ]).toString("base64");
})();

const state = {
  qrStatus: "new",
  poll147Calls: 0,
  logoutCalls: 0,
  deadSids: new Set<string>(),
  redirectHits: 0,
  chapter104Calls: 0,
  shelfCookies: [] as string[],
};

let mf: Miniflare;
let mainDb: D1Database;
let tdb: D1Database;
let oauthHeader: Record<string, string>;
let tomatoOAuth: Record<string, string>;

beforeAll(async () => {
  const bundle = await build({
    stdin: {
      contents: `
import gateway, { TomatoRuntimeDO as Runtime } from "./gateway/worker";
export class TomatoRuntimeDO extends Runtime {
  constructor(ctx, env) { super(ctx, env, async () => {}); }
}
export default {
  async fetch(r, env, ctx) {
    return gateway.fetch(r, { ...env, AUTH_PERIMETER: { limit: async () => ({ success: true }) } }, ctx);
  },
};
`,
      resolveDir: process.cwd(),
    },
    platform: "node",
    external: ["cloudflare:*"],
    plugins: [
      {
        // Advance only the lane clock. Session expiry and QR throttling use real time.
        name: "lane-clock",
        setup(b) {
          b.onResolve({ filter: /^\.\/lane-scheduler$/ }, ({ path }) => ({
            path,
            namespace: "lane-clock",
          }));
          b.onLoad({ filter: /.*/, namespace: "lane-clock" }, () => ({
            resolveDir: process.cwd(),
            contents: `
import { LaneScheduler as Scheduler } from "./gateway/adapters/tomato/lane-scheduler";
export class LaneScheduler extends Scheduler {
  constructor(options) {
    let now = Date.now();
    super({ ...options, now: () => now, setTimer: (run, ms) =>
      setTimeout(() => { now += ms; run(); }, 0) });
  }
}`,
          }));
        },
      },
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

  mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: [
        {
          type: "ESModule",
          path: "worker.mjs",
          contents: bundle.outputFiles[0]!.text,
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
      d1Databases: ["DB", "TOMATO_DB"],
      r2Buckets: ["FILES", "LIBRARY"],
      durableObjects: {
        TOMATO_RUNTIME: { className: "TomatoRuntimeDO", useSQLite: true },
      },
      bindings: {
        OWNER_GITHUB_ID: "1",
        GITHUB_CLIENT_ID: "local",
        GITHUB_CLIENT_SECRET: "fixture",
        CREDENTIAL_ENC_KEY: randomBytes(32).toString("base64"),
      },
      outboundService: async (r) => {
        const u = new URL(r.url);
        const p = u.pathname;
        const cookie = r.headers.get("cookie") || "";
        const sid = /sessionid=([^;]+)/.exec(cookie)?.[1] || "";

        if (p.includes("device_register")) {
          return Response.json({
            device_id_str: "7123456789012345678",
            install_id_str: "8123456789012345678",
          });
        }
        if (p.includes("app_alert_check"))
          return Response.json({ message: "success" });
        if (p.includes("privilege/add")) return Response.json({ code: 0 });
        if (p.includes("crypt/registerkey"))
          return Response.json({ code: 0, data: { key: KEY_B64, keyver: 1 } });
        if (p.includes("get_qrcode")) {
          return Response.json({
            message: "success",
            data: {
              token: QR_TOKEN,
              qrcode: "data:image/png;base64," + "B".repeat(500),
              qrcode_index_url: `https://reading.snssdk.com/ucenter_web/app/sdk-next?token=${QR_TOKEN}&uc_sdk=scan-auth`,
              expire_time: Math.floor(Date.now() / 1000) + 55,
              captcha: "",
              error_code: 0,
            },
          });
        }
        if (p.includes("check_qrconnect")) {
          state.poll147Calls++;
          if (state.qrStatus === "scanned")
            return Response.json({ code: 0, data: { status: "scanned" } });
          if (state.qrStatus === "success")
            return Response.json({
              code: 0,
              data: {
                status: "success",
                redirect_url:
                  "https://fanqienovel.com/passport/web/qr_login_callback",
              },
            });
          return Response.json({ code: 0, data: { status: "new" } });
        }
        if (p.includes("qr_login_callback")) {
          state.redirectHits++;
          return new Response(null, {
            status: 302,
            headers: [
              ["Location", "https://fanqienovel.com/main/writer/login"],
              [
                "Set-Cookie",
                "sessionid=qr-upstream-session-secret-777888; Path=/; HttpOnly",
              ],
              ["Set-Cookie", "passport_csrf_token=qr-csrf-secret-999; Path=/"],
            ],
          });
        }
        if (p.includes("passport/web/logout")) {
          state.logoutCalls++;
          if (sid) state.deadSids.add(sid);
          return new Response(null, {
            status: 302,
            headers: { Location: "https://fanqienovel.com/" },
          });
        }
        if (p.includes("/api/user/info/v2")) {
          if (!sid || sid.startsWith("bad-") || state.deadSids.has(sid))
            return Response.json({ code: -1 });
          return Response.json({
            code: 0,
            data: { id: "600123456", name: "宁姚书友" },
          });
        }
        if (p.includes("/bookshelf/list/v1/")) {
          state.shelfCookies.push(cookie);
          return Response.json({
            code: 0,
            data: {
              book_shelf_info_all: [
                {
                  book_id: "7422707296066604094",
                  group_id: "g1",
                  group_name: "在追",
                  modify_time: Date.now(),
                },
              ],
            },
          });
        }
        if (p.includes("/api/bookshelf/multidetail")) {
          return Response.json({
            code: 0,
            data: {
              detail_list: [
                {
                  book_id: "7422707296066604094",
                  book_name: "剑来",
                  author_name: "烽火戏诸侯",
                  abstract: "仙侠小说",
                  serial_count: 1200,
                },
              ],
            },
          });
        }
        if (p.endsWith("/reader/content/v1")) {
          state.chapter104Calls++;
          const html = `<p idx="0">${CHAPTER_SENTENCE}第一段内容足够长用于正文验收。</p><p idx="4">第二段带精确段落索引的正文宁姚在此。</p>`;
          return Response.json({ code: 0, data: { content: html } });
        }
        if (p.includes("/directory/list/v1/"))
          return Response.json({
            code: 0,
            data: { item_list: [{ id: "731", item_title: "fallback" }] },
          });
        if (p.includes("/directory/all_items/v")) {
          if (u.searchParams.get("book_id") === "7000000000000000001") {
            const marker = "MUSIC_U=sentinel Bearer sentinel";
            return Response.json({
              code: 0,
              data: { [marker]: marker, item_data_list: marker },
              message: marker,
            });
          }
          const items = Array.from({ length: 6 }, (_, i) => ({
            item_id: String(9500000000000000000n + BigInt(i)),
            title: `归档章${i + 1}`,
            version: "v1",
            order: i,
          }));
          return Response.json({ code: 0, data: { item_data_list: items } });
        }
        if (p.includes("/reader/batch_full/v")) {
          const ids = (u.searchParams.get("item_ids") || "")
            .split(",")
            .filter(Boolean);
          const data: Record<string, any> = {};
          for (const id of ids)
            data[id] = {
              code: 0,
              crypt_status: 1,
              content: `<p idx="0">整书归档第${id.slice(-2)}章正文宁姚剑气独特归档词，长度超过五十个汉字确保验收通过落库与全文索引。</p>`,
              title: "归档章",
            };
          return Response.json({ code: 0, data });
        }
        if (p.includes("/comment/add/")) {
          return Response.json({ code: 0, data: { comment_id: "777000111" } });
        }
        return Response.json({ code: 0, data: {} });
      },
    }),
  );

  const db = (await mf.getD1Database("DB")) as unknown as D1Database;
  await migrate(db, "DB");
  mainDb = db;
  tdb = (await mf.getD1Database("TOMATO_DB")) as unknown as D1Database;
  await migrate(tdb, "TOMATO_DB");

  for (const sid of [sidA, sidB])
    await db
      .prepare("INSERT INTO web_sessions VALUES(?,?,?)")
      .bind(sha(sid), "owner", Date.now() + 3_600_000)
      .run();

  await db
    .prepare("INSERT INTO oauth_clients VALUES('c1',0,'t','[]','none',NULL,0)")
    .run();
  for (const path of ["/mcp", "/mcp/tomato-novel"]) {
    const tok = "mcp_oat_" + randomBytes(32).toString("base64url");
    await db
      .prepare(
        "INSERT INTO oauth_grants(id,client_id,resource,scope,redirect_uri,challenge,created_at,expires_at,last_used_at) VALUES(?,'c1',?,'mcp:use','','',0,9999999999999,NULL)",
      )
      .bind(path, origin + path)
      .run();
    await db
      .prepare(
        "INSERT INTO oauth_tokens VALUES(?,?,'access',9999999999999,NULL)",
      )
      .bind(sha(tok), path)
      .run();
    if (path === "/mcp") oauthHeader = { Authorization: "Bearer " + tok };
    else tomatoOAuth = { Authorization: "Bearer " + tok };
  }
}, 90_000);

afterAll(async () => {
  await mf?.dispose();
});

function apiReq(
  path: string,
  init: RequestInit = {},
  session: "A" | "B" | null = "A",
) {
  const headers = new Headers(init.headers as any);
  if (session)
    headers.set("Cookie", `__Host-hub=${session === "A" ? sidA : sidB}`);
  return mf.dispatchFetch(origin + path, { ...init, headers } as any);
}

function authPost(
  path: string,
  body?: unknown,
  session: "A" | "B" = "A",
  extra?: Record<string, string>,
) {
  return apiReq(
    path,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: origin,
        "X-CSRF-Token": session === "A" ? csrfA : csrfB,
        ...(extra ?? {}),
      },
      body: JSON.stringify(body ?? {}),
    },
    session,
  );
}

async function mcpCall(
  name: string,
  args: Record<string, unknown>,
  hub = false,
  modern = false,
) {
  const r = await mf.dispatchFetch(
    origin + (hub ? "/mcp" : "/mcp/tomato-novel"),
    {
      method: "POST",
      headers: {
        ...(hub ? oauthHeader : tomatoOAuth),
        "Content-Type": "application/json",
        "MCP-Protocol-Version": modern ? "2026-07-28" : "2025-11-25",
        ...(modern ? { "Mcp-Method": "tools/call", "Mcp-Name": name } : {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 7,
        method: "tools/call",
        params: {
          name,
          arguments: args,
          _meta: modern
            ? {
                "io.modelcontextprotocol/protocolVersion": "2026-07-28",
                "io.modelcontextprotocol/clientCapabilities": {},
              }
            : undefined,
        },
      }),
    },
  );
  return { res: r, json: (await r.json()) as any };
}

it("enforces session, CSRF, Origin, method and unsupported-method boundaries on /api/me/apps", async () => {
  const r0 = await apiReq("/api/me/apps/tomato-novel/status", {}, null);
  expect(r0.status).toBe(401);

  const rAuth = await apiReq(
    "/api/me/apps/tomato-novel/status",
    { headers: { Authorization: "Bearer mcp_oat_x" } },
    "A",
  );
  expect(rAuth.status).toBe(401);

  const rOrigin = await authPost(
    "/api/me/apps/tomato-novel/start",
    { method: "qr" },
    "A",
    { Origin: "https://evil.example" },
  );
  expect(rOrigin.status).toBe(403);

  const rCsrf = await authPost(
    "/api/me/apps/tomato-novel/start",
    { method: "qr" },
    "A",
    { "X-CSRF-Token": "wrong" },
  );
  expect(rCsrf.status).toBe(403);

  expect((await apiReq("/api/me/apps/missing-provider/status")).status).toBe(
    404,
  );
  expect((await apiReq("/api/me/apps/unknown-app/status")).status).toBe(404);

  for (const action of ["start", "submit"]) {
    const invalid = await authPost("/api/me/apps/tomato-novel/" + action, { method: "unsupported" });
    expect(invalid.status).toBe(400);
  }

  const wrongMethod = await apiReq("/api/me/apps/tomato-novel/status", {
    method: "POST",
    headers: { Origin: origin, "X-CSRF-Token": csrfA },
  });
  expect(wrongMethod.status).toBe(405);
  expect(wrongMethod.headers.get("Allow")).toBe("GET");

  const badLogout = await apiReq(
    "/api/me/apps/tomato-novel?upstream_logout=maybe",
    {
      method: "DELETE",
      headers: { Origin: origin, "X-CSRF-Token": csrfA },
    },
  );
  expect(badLogout.status).toBe(400);

  const f = dbFixture();
  await f.DB.prepare("INSERT INTO web_sessions VALUES(?,?,?)")
    .bind(sha(sidA), "o", Date.now() + 60000)
    .run();
  const env = {
    DB: f.DB,
    AUTH_PERIMETER: { limit: async () => ({ success: false }) },
    OWNER_GITHUB_ID: "1",
    GITHUB_CLIENT_ID: "x",
    GITHUB_CLIENT_SECRET: "x",
  } as unknown as Env;
  for (const action of ["start", "submit"]) {
  const response = await router.fetch(
    new Request(origin + "/api/me/apps/tomato-novel/" + action, {
      method: "POST",
      headers: {
        Cookie: `__Host-hub=${sidA}`,
        Origin: origin,
        "X-CSRF-Token": csrfA,
        "Content-Type": "application/json",
      },
      body: '{}',
    }),
    env,
    { waitUntil() {} } as unknown as ExecutionContext,
  );
  expect(response.status).toBe(400);
  }
  expect((await router.fetch(new Request(origin + "/auth/github"),env, {waitUntil(){}} as unknown as ExecutionContext)).status).toBe(429);
}, 30_000);
it("runs QR start/poll/confirm over real DO RPC with encrypted jar and clean logout semantics", async () => {
  const st = await apiReq("/api/me/apps/tomato-novel/status");
  const stJ = (await st.json()) as any;
  expect(st.status).toBe(200);
  expect(stJ.methods).toEqual(["qr", "cookie"]);
  expect(stJ.account.connected).toBe(false);

  const qrRes = await authPost("/api/me/apps/tomato-novel/start", {
    method: "qr",
  });
  expect(qrRes.status).toBe(200);
  const qr = (await qrRes.json()) as any;
  expect(qr.matrix.length).toBe(qr.size);
  expect(qr.size).toBeGreaterThan(20);
  expect(qr.matrix[0].every((x: boolean) => x === false)).toBe(true);
  expect(JSON.stringify(qr)).not.toContain(QR_TOKEN);

  const attempt = () =>
    mainDb
      .prepare(
        "SELECT status,secret_enc FROM app_auth_sessions WHERE slug='tomato-novel' AND attempt_id=?",
      )
      .bind(qr.attempt_id)
      .first<{ status: string; secret_enc: string | null }>();
  const secret = (await attempt())?.secret_enc;
  expect(secret?.startsWith("1.")).toBe(true);
  expect(secret?.includes(QR_TOKEN)).toBe(false);
  const pollDue = () =>
    mainDb
      .prepare(
        "UPDATE app_auth_sessions SET next_poll_at=0 WHERE slug='tomato-novel' AND attempt_id=?",
      )
      .bind(qr.attempt_id)
      .run();
  // Cross-session poll 404 and upstream throttle.
  expect(
    (
      await authPost(
        "/api/me/apps/tomato-novel/poll",
        { attempt_id: qr.attempt_id },
        "B",
      )
    ).status,
  ).toBe(404);
  const p1 = (await (
    await authPost("/api/me/apps/tomato-novel/poll", {
      attempt_id: qr.attempt_id,
    })
  ).json()) as any;
  expect(p1.status).toBe("new");
  const afterFirst = state.poll147Calls;
  await authPost("/api/me/apps/tomato-novel/poll", {
    attempt_id: qr.attempt_id,
  });
  expect(state.poll147Calls).toBe(afterFirst);

  // Scanned -> confirmed once the next poll is due.
  state.qrStatus = "scanned";
  await pollDue();
  const pScan = (await (
    await authPost("/api/me/apps/tomato-novel/poll", {
      attempt_id: qr.attempt_id,
    })
  ).json()) as any;
  expect(pScan.status).toBe("scanned");

  state.qrStatus = "success";
  await pollDue();
  const pOk = (await (
    await authPost("/api/me/apps/tomato-novel/poll", {
      attempt_id: qr.attempt_id,
    })
  ).json()) as any;
  expect(pOk.status).toBe("confirmed");
  expect(pOk.account.connected).toBe(true);
  expect(pOk.account.display_name).toBe("宁姚书友");
  expect(JSON.stringify(pOk)).not.toContain(
    "qr-upstream-session-secret-777888",
  );
  expect(state.redirectHits).toBeGreaterThanOrEqual(1);

  expect(await attempt()).toMatchObject({
    status: "confirmed",
    secret_enc: null,
  });
  const binding = () =>
    mainDb
      .prepare(
        "SELECT binding_epoch,session_status,credentials_enc FROM app_accounts WHERE slug='tomato-novel'",
      )
      .first<{
        binding_epoch: number;
        session_status: string;
        credentials_enc: string | null;
      }>();
  const active = await binding();
  expect(active?.credentials_enc?.startsWith("1.")).toBe(true);
  expect(active?.credentials_enc?.includes("qr-upstream-session-secret")).toBe(
    false,
  );
  expect(
    await tdb
      .prepare("SELECT account_id FROM tomato_app_state WHERE id=1")
      .first("account_id"),
  ).toBeNull();
  // UserLane obtains the current session from the gateway.
  const shelf = await mcpCall("list_shelf", {
    view: "shelf",
    offset: 0,
    limit: 10,
    force_refresh: true,
  });
  expect(shelf.json.result?.isError).not.toBe(true);
  expect(shelf.json.result.structuredContent.items[0].title).toBe("剑来");
  expect(state.shelfCookies.at(-1)).toContain(
    "sessionid=qr-upstream-session-secret-777888",
  );

  // Default disconnect never calls API-148; explicit logout calls 148 and confirms.
  await tdb
    .prepare(
      "UPDATE tomato_app_state SET connected=1,session_status='active',account_id='legacy' WHERE id=1",
    )
    .run();
  const del1 = await apiReq("/api/me/apps/tomato-novel", {
    method: "DELETE",
    headers: { Origin: origin, "X-CSRF-Token": csrfA },
  });
  expect(((await del1.json()) as any).upstream_logout).toBe("not_requested");
  expect(state.logoutCalls).toBe(0);
  expect(await binding()).toMatchObject({
    binding_epoch: active!.binding_epoch + 1,
    session_status: "unbound",
    credentials_enc: null,
  });

  expect(
    await tdb
      .prepare(
        "SELECT connected,session_status,account_id,shelf_fetched_at FROM tomato_app_state WHERE id=1",
      )
      .first(),
  ).toEqual({
    connected: 0,
    session_status: "unbound",
    account_id: null,
    shelf_fetched_at: null,
  });
  expect((await mcpCall("list_shelf", {})).json.result.isError).toBe(true);
  expect(
    (await mcpCall("get_library_status", {})).json.result.structuredContent
      .account.connected,
  ).toBe(false);
  // Cookie fallback: bad cookie 422 preserves, good cookie connects and invalidates pending QR.
  const qr2 = (await (
    await authPost("/api/me/apps/tomato-novel/start", { method: "qr" })
  ).json()) as any;
  const badSub = await authPost("/api/me/apps/tomato-novel/submit", {
    method: "cookie",
    cookie: "sessionid=bad-cookie-value-abcdef012345",
  });
  expect(badSub.status).toBe(422);
  expect(badSub.status).not.toBe(200);

  const goodSub = await authPost("/api/me/apps/tomato-novel/submit", {
    method: "cookie",
    cookie: GOOD_COOKIE,
  });
  expect(goodSub.status).toBe(200);
  expect(((await goodSub.json()) as any).account.connected).toBe(true);
  const qr2Poll = (await (
    await authPost("/api/me/apps/tomato-novel/poll", {
      attempt_id: qr2.attempt_id,
    })
  ).json()) as any;
  expect(qr2Poll.status).toBe("expired");

  const beforeRejected = (await binding())?.credentials_enc;
  expect(
    (
      await authPost("/api/me/apps/tomato-novel/submit", {
        method: "cookie",
        cookie: "sessionid=bad-cookie-value-abcdef012345",
      })
    ).status,
  ).toBe(422);
  expect((await binding())?.credentials_enc === beforeRejected).toBe(true);
  const del2 = await apiReq("/api/me/apps/tomato-novel?upstream_logout=true", {
    method: "DELETE",
    headers: { Origin: origin, "X-CSRF-Token": csrfA },
  });
  expect(((await del2.json()) as any).upstream_logout).toBe("confirmed");
  expect(state.logoutCalls).toBe(1);
}, 45_000);

it("keeps a masked directory failure private across the DO boundary", async () => {
  const { json, res } = await mcpCall(
    "get_directory",
    { book_id: "7000000000000000001" },
    false,
    true,
  );
  expect(json.result.structuredContent.chapters).toMatchObject([
    { item_id: "731" },
  ]);
  expect(json.result._meta["dev.isok/tomato"]).toBeDefined();
  expect(JSON.stringify(json)).not.toMatch(
    /sentinel|MUSIC_U|drift|doTelemetry|"shape"/,
  );
  const id = res.headers.get("X-Call-Id");
  const read = () =>
    mainDb
      .prepare("SELECT meta_json FROM call_logs WHERE id=?")
      .bind(id)
      .first<string>("meta_json");
  await expect.poll(read).toBeTruthy();
  const meta = (await read())!;
  expect(JSON.parse(meta).drift).toEqual([
    { endpoint: "API-089", outcome: "shape" },
  ]);
  expect(meta).not.toMatch(/sentinel|MUSIC_U|Bearer/);
});

it("serves MCP tools with versioned _meta, immutable R2 caching, FTS search and Code Mode bridge", async () => {
  const toolsList = await mf.dispatchFetch(origin + "/mcp/tomato-novel", {
    method: "POST",
    headers: {
      ...tomatoOAuth,
      "Content-Type": "application/json",
      "MCP-Protocol-Version": "2025-11-25",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  const tl = (await toolsList.json()) as any;
  expect(
    tl.result.tools.slice(-2).map((t: { name: string }) => t.name),
  ).toEqual(["inspect_calls", "report_andon"]);
  expect(tl.result.tools.slice(0, -2)).toHaveLength(manifest.tools.length);

  // Archive a small whole book via manage_library step_archive (DO slice runner).
  const abid = "7422707296066604094";
  const start = await mcpCall("manage_library", {
    action: "start_archive",
    book_id: abid,
    build_fulltext_index: true,
  });
  expect(start.json.result?.isError).not.toBe(true);
  const step = await mcpCall("manage_library", {
    action: "step_archive",
    book_id: abid,
  });
  expect(step.json.result?.isError).not.toBe(true);
  expect(
    step.json.result.structuredContent.job.completed_chapters,
  ).toBeGreaterThanOrEqual(6);

  // search_library finds indexed body from R2 via contentless FTS5.
  const srch = await mcpCall("search_library", {
    query: "独特归档词",
    scope: "bodies",
    book_id: abid,
    offset: 0,
    limit: 10,
  });
  expect(srch.json.result?.isError).not.toBe(true);
  expect(srch.json.result.structuredContent.items.length).toBeGreaterThan(0);
  expect(srch.json.result.structuredContent.items[0].para_index).toBe(0);

  // get_chapter F0 path on non-archived item: fetches upstream once then serves R2 locally.
  const itemId = "9700000000000000001";
  await tdb
    .prepare(
      "INSERT OR IGNORE INTO tomato_chapters (book_id, item_id, chapter_order, title, upstream_version, updated_at) VALUES (?, ?, 999, '外部章', 'v1', ?)",
    )
    .bind(abid, itemId, Date.now())
    .run();
  const g1 = await mcpCall("get_chapter", {
    book_id: abid,
    item_id: itemId,
    offset: 0,
    limit: 10,
  });
  expect(g1.json.result?.isError).not.toBe(true);
  expect(g1.json.result.structuredContent.paragraphs[0].text).toContain(
    CHAPTER_SENTENCE,
  );
  expect(g1.json.result).not.toHaveProperty("_meta");
  expect(g1.json.result.structuredContent.source).toBeTruthy();
  expect(g1.json.result.structuredContent.freshness.ttl_sec).toBeGreaterThan(0);

  const callsAfterFirst = state.chapter104Calls;
  const wrong = { book_id: "222", item_id: itemId };
  for (const [tool, args] of [
    ["get_chapter", wrong],
    ["get_chapter", { ...wrong, force_refresh: true }],
    ["put_mark", { ...wrong, action: "upsert", note_text: "wrong" }],
  ] as const) {
    const rejected = await mcpCall(tool, args);
    expect(rejected.json.result.isError).toBe(true);
    expect(rejected.json.result.content[0].text).toMatch(
      /INVALID_ARGUMENTS.*get_directory/,
    );
  }
  expect(
    await tdb
      .prepare("SELECT id FROM tomato_marks WHERE book_id='222'")
      .first(),
  ).toBeNull();
  expect(
    (await mcpCall("get_chapter", { item_id: itemId })).json.result
      .structuredContent.book_id,
  ).toBe(abid);
  const g2 = await mcpCall(
    "get_chapter",
    {
      book_id: abid,
      item_id: itemId,
      offset: 0,
      limit: 10,
    },
    false,
    true,
  );
  expect(g2.json.result._meta["dev.isok/tomato"]).toBeTruthy();
  expect(g2.json.result._meta["dev.isok/call"]).toEqual(
    g2.json.result.structuredContent.call_meta,
  );
  expect(g2.json.result.structuredContent.freshness.cached).toBe(true);
  expect(g2.json.result.structuredContent.paragraphs[0].text).toContain(
    CHAPTER_SENTENCE,
  );
  expect(state.chapter104Calls).toBe(callsAfterFirst);

  // Code Mode bridge via hub.run_code gets structuredContent (not raw _meta).
  const rc = await mcpCall(
    "run_code",
    {
      code: `return hub.tomato_novel.get_chapter({ book_id: "${abid}", item_id: "${itemId}" })`,
    },
    true,
  );
  expect(rc.json.result?.isError).not.toBe(true);
  expect(
    rc.json.result.structuredContent.value.paragraphs.length,
  ).toBeGreaterThan(0);
  expect(rc.json.result.structuredContent.value.freshness).toBeTruthy();
  expect(rc.json.result.structuredContent.value.message).toBeNull();

  // Local note write + list merge offline (openWorldHint false).
  const putM = await mcpCall("put_mark", {
    action: "upsert",
    kind: "note",
    item_id: itemId,
    para_index: 4,
    note_text: "个人伏笔笔记",
  });
  expect(putM.json.result?.isError).not.toBe(true);
  const listM = await mcpCall("list_marks", {
    origin: "local",
    kind: "all",
    view: "items",
    offset: 0,
    limit: 10,
  });
  expect(
    listM.json.result.structuredContent.items.some(
      (m: any) => m.note_text === "个人伏笔笔记",
    ),
  ).toBe(true);

  // Community write post_community uses UserLane (reconnect cookie after earlier logout? Test unauth or connect first).
  const conn = await authPost("/api/me/apps/tomato-novel/submit", {
    method: "cookie",
    cookie: "sessionid=final-cookie-secret-999999; passport_csrf_token=c9",
  });
  expect(conn.status).toBe(200);
  const post = await mcpCall("post_community", {
    action: "add_book_review",
    book_id: abid,
    text: "写得不错",
    score: 8,
  });
  expect(post.json.result?.isError).not.toBe(true);
  expect(post.json.result.structuredContent.ok).toBe(true);
  expect(post.json.result.structuredContent.comment_id).toBe("777000111");

  const status = await mcpCall("get_library_status", { verify_account: true });
  expect(status.json.result.structuredContent.account.connected).toBe(true);
  expect(
    status.json.result.structuredContent.library.archived_chapters,
  ).toBeGreaterThanOrEqual(6);

  // Hourly Cron reconcile via DO RPC is callable and clean.
  const ns = await mf.getDurableObjectNamespace("TOMATO_RUNTIME");
  const id = (ns as any).idFromName("tomato-runtime");
  const stub = (ns as any).get(id);
  const rec = await stub.reconcileFromCron();
  expect(typeof rec.rearmed_jobs).toBe("number");
}, 60_000);
