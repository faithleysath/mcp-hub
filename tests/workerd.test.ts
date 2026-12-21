import { it, expect } from "vitest";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { randomBytes, createHash } from "node:crypto";
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const origin = "https://mcp.isok.dev";
it("workerd: migration, sessions, invites, API keys, custom endpoints, limiter and shared cache", async () => {
  const bundle = await build({
    stdin: {
      contents: `
 import gateway,{RateLimitDO,FeedbackLedger} from "./apps/gateway/worker";
 export {RateLimitDO,FeedbackLedger};
 export default {fetch(r,env,ctx){
 const guard={limit:async()=>({success:true})};
 return gateway.fetch(r,{...env,IP_SALT:"local",LOGIN_MINUTE:guard,EDGE_IP_GUARD:guard,EVENTS:{writeDataPoint(){}}},ctx)
 }}`,
      resolveDir: process.cwd(),
    },
    platform: "node",
    external: ["cloudflare:*"],
    plugins: [
      {
        name: "quickjs",
        setup(b) {
          b.onResolve({ filter: /\.wasm$/ }, () => ({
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
  let forwarded = 0;
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: [
        {
          type: "ESModule",
          path: "worker.mjs",
          contents: bundle.outputFiles[0].text,
        },
        {
          type: "CompiledWasm",
          path: "quickjs.wasm",
          contents: readFileSync(
            "node_modules/@jitl/quickjs-wasmfile-release-sync/dist/emscripten-module.wasm",
          ),
        },
      ],
      compatibilityDate: "2026-12-16",
      compatibilityFlags: ["nodejs_compat", "global_fetch_strictly_public"],
      d1Databases: ["DB"],
      durableObjects: {
        LIMITER: { className: "RateLimitDO", useSQLite: true },
        LEDGER: { className: "FeedbackLedger", useSQLite: true },
      },
      serviceBindings: {
        TOMATO_NOVEL: async (r) => {
          forwarded++;
          for (const h of ["cookie", "authorization", "x-api-key"])
            expect(r.headers.has(h)).toBe(false);
          const { id } = (await r.json()) as { id: number };
          return Response.json(
            {
              jsonrpc: "2.0",
              id,
              result: { content: [{ type: "text", text: '{"items":[1]}' }] },
            },
            { headers: { "X-MCP-Outcome": "ok" } },
          );
        },
      },
    }),
  );
  try {
    const db = await mf.getD1Database("DB");
    const migrate = (name: string) =>
      db.exec(
        readFileSync(
          "apps/gateway/migrations/" + name + ".sql",
          "utf8",
        ).replaceAll("\n", " "),
      );
    for (const m of ["0001_identity", "0002_user_packs", "0003_devices"])
      await migrate(m);
    async function session(uid: string, n: number, status: string) {
      const sid = randomBytes(32).toString("hex");
      await db
        .prepare("INSERT INTO users VALUES(?,?,?,?,1)")
        .bind(uid, n, uid, status)
        .run();
      await db
        .prepare("INSERT INTO web_sessions VALUES(?,?,?)")
        .bind(sha(sid), uid, Date.now() + 600000)
        .run();
      return {
        Cookie: "__Host-hub=" + sid,
        Origin: origin,
        "X-CSRF-Token": sha("csrf:" + sid),
      };
    }
    const owner = await session("u", 1, "active");
    await migrate("0004_simplify_and_governance");
    const pending = await session("p", 2, "pending"),
      other = await session("o", 3, "pending");
    const api = async (
      path: string,
      headers: Record<string, string>,
      method = "GET",
      body?: unknown,
    ) => {
      const r = await mf.dispatchFetch(origin + "/api/me" + path, {
        method,
        headers,
        body: JSON.stringify(body),
      });
      expect(r.headers.get("Cache-Control")).toBe("private, no-store");
      return r;
    };
    expect(await (await api("", owner)).json()).toMatchObject({
      status: "active",
    });
    const create = (h: typeof owner) =>
      api("/keys", h, "POST", { label: "client" });
    expect((await create(pending)).status).toBe(403);
    expect(
      (await create({ ...owner, Origin: "https://invalid.example" })).status,
    ).toBe(403);
    expect((await create({ ...owner, "X-CSRF-Token": "wrong" })).status).toBe(
      403,
    );
    const code = randomBytes(18).toString("hex");
    await db
      .prepare(
        "INSERT INTO invite_codes(code_hash,code_prefix,created_at) VALUES(?,'a',1)",
      )
      .bind(sha(code))
      .run();
    const activate = (h: typeof owner) => api("/activate", h, "POST", { code });
    const results = await Promise.all([activate(pending), activate(other)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 400]);
    const second = results[0].status === 200 ? pending : other;
    expect((await activate(second)).status).toBe(409);
    expect(
      await db
        .prepare("SELECT used_count FROM invite_codes")
        .first("used_count"),
    ).toBe(1);
    const key = (await (await create(owner)).json()) as {
      key: string;
      id: string;
    };
    expect(key.key).toMatch(/^mcp_live_[\w-]{8}_[\w-]{32}$/);
    const foreign = (await (await create(second)).json()) as { key: string };
    expect((await api("/keys/" + key.id, second, "DELETE")).status).toBe(404);
    expect(
      (await api("/keys/" + key.id, owner, "PATCH", { label: "new" })).status,
    ).toBe(200);
    const listed = await (await api("/keys", owner)).text();
    expect(listed).not.toContain(key.key);
    expect(listed).not.toContain(sha(key.key));
    for (let i = 1; i < 5; i++) expect((await create(owner)).status).toBe(201);
    expect((await create(owner)).status).toBe(409);
    const endpoint = {
      name: "profile",
      config: { tools: ["tomato-novel.get_hot_search"] },
    };
    const profile = (await (
      await api("/endpoints", owner, "POST", endpoint)
    ).json()) as { id: string };
    expect(profile.id).toMatch(/^pf_[\w-]{12}$/);
    const ep = "/endpoints/" + profile.id;
    expect((await api(ep, second, "PUT", endpoint)).status).toBe(404);
    expect((await api(ep, second, "DELETE")).status).toBe(404);
    expect((await api(ep, owner, "PUT", endpoint)).status).toBe(200);
    for (let i = 1; i < 10; i++)
      expect((await api("/endpoints", owner, "POST", endpoint)).status).toBe(
        201,
      );
    expect((await api("/endpoints", owner, "POST", endpoint)).status).toBe(409);
    const auth = { "X-API-Key": key.key },
      bearer = { Authorization: "Bearer " + key.key },
      custom = "/mcp/c/" + profile.id;
    const rpc = (
      path: string,
      headers: Record<string, string> = {},
      name = "search_tools",
      args: object = {},
    ) =>
      mf.dispatchFetch(origin + path, {
        method: "POST",
        headers,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      });
    const find = async (path: string, h: Record<string, string>) =>
      JSON.parse(
        ((await (await rpc(path, h)).json()) as any).result.content[0].text,
      );
    await db
      .prepare(
        "INSERT INTO runtime_config VALUES('globalByService',?,1,'test')",
      )
      .bind(JSON.stringify({ "tomato-novel": { minute: 1, burst: 1 } }))
      .run();
    await db
      .prepare("INSERT INTO runtime_config VALUES('services',?,1,'test')")
      .bind(
        JSON.stringify({
          bilibili: { enabled: false, maintenanceMessage: "maintenance" },
        }),
      )
      .run();
    for (const h of [
      { "X-API-Key": "" },
      { Authorization: "Basic x" },
      { ...auth, Authorization: "Bearer " + foreign.key },
      { "X-API-Key": key.key + "x" },
    ] as Record<string, string>[]) {
      const r = await rpc("/mcp", h);
      expect(r.status).toBe(401);
      expect(r.headers.get("Cache-Control")).toBe("private, no-store");
    }
    expect((await rpc(custom)).status).toBe(401);
    expect((await rpc(custom, { "X-API-Key": foreign.key })).status).toBe(404);
    expect((await rpc(custom + "?services=bilibili", auth)).status).toBe(400);
    expect((await rpc("/mcp?services=unknown")).status).toBe(400);
    expect((await find(custom, { ...auth, ...bearer })).tools).toHaveLength(1);
    expect(
      (await find("/mcp?services=netease-music", bearer)).tools,
    ).toHaveLength(9);
    expect(await find("/mcp?services=bilibili", {})).toMatchObject({
      tools: [],
      notice: expect.stringContaining("maintenance"),
    });
    expect((await rpc("/mcp/bilibili")).status).toBe(503);
    const path = "/mcp/tomato-novel",
      tool = "get_hot_search";
    const first = await rpc(path, { ...auth, Cookie: "ignore" }, tool);
    expect(first.headers.get("X-MCP-Cache")).toBe("miss");
    await first.text();
    expect((await rpc(path, {}, tool)).headers.get("X-MCP-Cache")).toBe("hit");
    const result = (await (
      await rpc(custom, auth, "run_code", {
        code: "return hub.tomato_novel.get_hot_search({})",
      })
    ).json()) as any;
    expect(result.result.content[0].text).toContain("items");
    expect((await rpc(path, bearer, tool, { page: 2 })).status).toBe(429);
    expect(forwarded).toBe(1);
    expect(
      await db
        .prepare("SELECT last_used_at FROM api_keys WHERE id=?")
        .bind(key.id)
        .first("last_used_at"),
    ).toBeGreaterThan(0);
    expect((await api(ep, owner, "DELETE")).status).toBe(204);
    expect((await rpc(custom, auth)).status).toBe(404);
    expect((await api("/keys/" + key.id, owner, "DELETE")).status).toBe(204);
    expect((await rpc(path, auth, tool)).status).toBe(401);
    await db.exec("UPDATE users SET status='disabled'");
    expect((await rpc("/mcp", { "X-API-Key": foreign.key })).status).toBe(401);
    expect((await api("", owner)).status).toBe(401);
  } finally {
    await mf.dispose();
  }
}, 30000);
