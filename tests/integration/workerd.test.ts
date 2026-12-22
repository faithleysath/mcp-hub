import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { rpc as bili } from "../../servers/bilibili";
import { compatibility } from "../integration/harness";
import { it, expect, vi } from "vitest";
import tomato from "../../servers/tomato-novel";
vi.mock("../../servers/tomato-novel/wasm-core", () => ({
  setSignal: vi.fn(),
  setWasmStorage: vi.fn(),
  initWasm: vi.fn(),
  wasmCall: vi.fn(),
}));
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { randomBytes, createHash } from "node:crypto";
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const origin = "https://mcp.isok.dev";
async function fixture() {
  const bundle = await build({
    stdin: {
      contents: `
 import gateway,{RateLimitDO,HubLedger} from "./gateway/worker";
 export {RateLimitDO,HubLedger};
 export default {fetch(r,env,ctx){
 const guard={limit:async()=>({success:true})};
 const LEDGER={idFromName:n=>env.LEDGER.idFromName(n),get:id=>({fetch:(url,init)=>url==="https://ledger/submit"?Response.json({decision:"duplicate",message:"已有反馈",number:7,url:"https://example.org/7"}):env.LEDGER.get(id).fetch(url,init)})};
 return gateway.fetch(r,{...env,LEDGER,FEEDBACK_MINUTE:guard,IP_SALT:"local",LOGIN_MINUTE:guard,EDGE_IP_GUARD:guard,EVENTS:{writeDataPoint(){}}},ctx)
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
      ...compatibility,
      d1Databases: ["DB"],
      durableObjects: {
        LIMITER: { className: "RateLimitDO", useSQLite: true },
        LEDGER: { className: "HubLedger", useSQLite: true },
      },
      bindings: { BILIBILI_ORIGIN_KEY: "fixture" },
      outboundService: async (r) => {
        if (r.url === "https://bili-origin.isok.dev/mcp")
          return bili(await r.json());
        if (r.url.startsWith("https://music.163.com/api/"))
          return Response.json({ code: 200, list: [] });
        throw Error("Unexpected origin");
      },
      serviceBindings: {
        TOMATO_NOVEL: async (r) => {
          forwarded++;
          for (const h of ["cookie", "authorization", "x-api-key"])
            expect(r.headers.has(h)).toBe(false);
          const { id, params } = (await r.clone().json()) as any;
          if (params?.name === "resolve_link") {
            expect(r.headers.get("MCP-Protocol-Version")).toBe("2025-11-25");
            return tomato.fetch(
              new Request("https://internal/mcp", {
                method: "POST",
                headers: Object.fromEntries(r.headers),
                body: await r.text(),
              }),
              { TOMATO_NOVEL_CONFIG: {} as KVNamespace },
            );
          }
          if (params?.arguments?.fixture === "large")
            return Response.json({
              jsonrpc: "2.0",
              id,
              result: { content: [{ type: "text", text: "x".repeat(70000) }] },
            });
          if (params?.arguments?.fixture === "image")
            return Response.json({
              jsonrpc: "2.0",
              id,
              result: {
                structuredContent: { id: 9 },
                content: [
                  { type: "image", mimeType: "image/png", data: "eA==" },
                ],
              },
            });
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
        readFileSync("gateway/migrations/" + name + ".sql", "utf8").replaceAll(
          "\n",
          " ",
        ),
      );
    await migrate("0001_init");
    const rpc = (
      path: string,
      headers: Record<string, string> = {},
      name = "search_tools",
      args: object = {},
    ) =>
      mf.dispatchFetch(origin + path, {
        method: "POST",
        headers: { "MCP-Protocol-Version": "2025-11-25", ...headers },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      });

    return { mf, db, rpc, forwarded: () => forwarded };
  } catch (err) {
    await mf.dispose();
    throw err;
  }
}
const versions = [
  "2026-07-28",
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
  "2024-10-07",
];
const modern = versions[0],
  prefix = "io.modelcontextprotocol/";
const metadata = {
  [prefix + "protocolVersion"]: modern,
  [prefix + "clientCapabilities"]: {},
};
const customPath = "/mcp/c/pf_abcdefghijkl";
const routes = [
  ["/mcp", 3, "search_tools", {}],
  [customPath, 3, "search_tools", {}],
  [
    "/mcp/tomato-novel",
    28,
    "resolve_link",
    { url: "https://fanqienovel.com/page/7663395604340411416" },
  ],
  ["/mcp/bilibili", 16, "bili_resolve", { input: "av170001" }],
  ["/mcp/netease-music", 10, "netease_charts", {}],
] as const;
it("workerd: hub feedback remains available during full maintenance", async () => {
  const { mf, db } = await fixture();
  try {
    const services = Object.fromEntries(
      ["bilibili", "tomato-novel", "netease-music"].map((k) => [
        k,
        { enabled: false, maintenanceMessage: "offline" },
      ]),
    );
    await db
      .prepare("INSERT INTO runtime_config VALUES('services',?,1,'test')")
      .bind(JSON.stringify(services))
      .run();
    async function send(method: string, params = {}) {
      const res = await mf.dispatchFetch(origin + "/mcp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "MCP-Protocol-Version": "2025-11-25",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
      return ((await res.json()) as any).result;
    }
    const list = await send("tools/list");
    expect(list.tools.at(-1).inputSchema.properties.service.enum).toEqual([
      "hub",
    ]);
    for (const service of ["hub", "portal", "bilibili", undefined]) {
      const result = await send("tools/call", {
        name: "submit_feedback",
        arguments: {
          service,
          kind: "bug",
          summary: "搜索异常",
          detail: "search_tools 查询工具时出现错误",
        },
      });
      expect(result.isError).toBe(service !== "hub");
      if (result.isError)
        expect(result).not.toHaveProperty("structuredContent");
      else expect(result.structuredContent.decision).toBe("duplicate");
    }
  } finally {
    await mf.dispose();
  }
});
it.each(routes)(
  "workerd: six wire versions and SDK v1 at %s",
  async (path, count, name, args) => {
    const { mf, db } = await fixture();
    try {
      const custom = path === customPath;
      const serverName = custom || path === "/mcp" ? "mcp-hub" : path.slice(5);
      const key =
        "mcp_live_" +
        randomBytes(6).toString("base64url") +
        "_" +
        randomBytes(24).toString("base64url");
      await db.exec("INSERT INTO users VALUES('u',1,'fixture','active',1)");
      await db
        .prepare(
          "INSERT INTO api_keys(id,user_id,label,key_prefix,key_hash,created_at) VALUES('k','u','test','test',?,1)",
        )
        .bind(sha(key))
        .run();
      if (custom)
        await db
          .prepare("INSERT INTO code_endpoints VALUES(?,'u','test',?,1,1)")
          .bind(
            path.slice(7),
            JSON.stringify({ tools: ["bilibili.bili_resolve"] }),
          )
          .run();
      const auth: Record<string, string> = custom ? { "X-API-Key": key } : {};
      const url = origin + path;
      const cors = await mf.dispatchFetch(url, {
        method: "OPTIONS",
        headers: { Origin: origin },
      });
      expect(cors.status).toBe(204);
      for (const header of [
        "Mcp-Method",
        "Mcp-Name",
        "MCP-Protocol-Version",
        "MCP-Session-Id",
        "Authorization",
        "X-API-Key",
        "Content-Type",
        "Accept",
      ])
        expect(
          cors.headers.get("Access-Control-Allow-Headers")?.split(", "),
        ).toContain(header);
      const send = async (
        method: string,
        headers: Record<string, string>,
        params: object = {},
        notify = false,
      ) => {
        const r = await mf.dispatchFetch(url, {
          method: "POST",
          headers: {
            ...auth,
            ...headers,
            "Content-Type": "application/json",
            Accept: "application/json, text/event-stream",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: notify ? undefined : 7,
            method,
            params,
          }),
        });
        expect(r.headers.get("Cache-Control")).toBe("private, no-store");
        if (r.status === 202) {
          expect(await r.text()).toBe("");
          return { status: r.status };
        }
        const msg = (await r.json()) as any;
        if (notify) expect(msg).not.toHaveProperty("id");
        else expect(msg.id).toBe(7);
        return { status: r.status, ...msg };
      };
      for (const v of versions) {
        const current = v === modern;
        const call = async (
          method: string,
          params: Record<string, unknown> = {},
          notify = false,
        ) => {
          const headers: Record<string, string> = {};
          if (method !== "initialize" || current)
            headers["MCP-Protocol-Version"] = v;
          if (current) {
            headers["Mcp-Method"] = method;
            if (method === "tools/call")
              headers["Mcp-Name"] = String(params.name);
            params = { ...params, _meta: metadata };
          }
          const msg = await send(method, headers, params, notify);
          expect(msg.status, JSON.stringify(msg.error)).toBe(
            notify ? 202 : 200,
          );
          if (notify) return;
          if (current) {
            expect(msg.result.resultType).toBe("complete");
            expect(msg.result._meta[prefix + "serverInfo"]).toMatchObject({
              name: serverName,
              version: expect.any(String),
            });
            if (method !== "tools/call") {
              expect(msg.result.cacheScope).toBe(custom ? "private" : "public");
              expect(
                Number.isInteger(msg.result.ttlMs) && msg.result.ttlMs >= 0,
              ).toBe(true);
            }
          } else
            for (const k of ["resultType", "ttlMs", "cacheScope"])
              expect(msg.result).not.toHaveProperty(k);
          return msg.result;
        };
        const hello = current
          ? await call("server/discover")
          : await call("initialize", {
              protocolVersion: v,
              capabilities: {},
              clientInfo: { name: "test", version: "1" },
            });
        if (!current) expect(hello.serverInfo.name).toBe(serverName);
        if (serverName === "tomato-novel")
          expect(hello.instructions).not.toContain("tomato-novel-mcp");
        if (count === 3)
          expect(hello.instructions).toMatch(
            /search_tools.*run_code.*submit_feedback.*explicit consent/,
          );
        if (current)
          expect(hello).toMatchObject({
            supportedVersions: versions,
            capabilities: { tools: {} },
          });
        else {
          expect(hello.protocolVersion).toBe(v);
          await call("notifications/initialized", {}, true);
          expect(await call("ping")).toEqual({});
        }
        const tools = (await call("tools/list")).tools;
        expect(tools).toHaveLength(count);
        const structured = v >= "2025-06-18";
        expect(tools.at(-1).inputSchema.properties.detail.minLength).toBe(10);
        for (const key of ["tool_name", "repro"])
          expect(tools.at(-1).inputSchema.properties[key].maxLength).toBe(587);
        if (count === 3) {
          expect(tools.at(-1).inputSchema.properties.service.enum).toEqual([
            "hub",
            ...tools[0].inputSchema.properties.service.enum,
          ]);
          if (custom)
            expect(tools[1].description).toContain(
              "hub.bilibili.bili_resolve(args)",
            );
          if (structured)
            expect(tools[0].outputSchema.required).toEqual(["tools", "total"]);
          expect(tools[0].inputSchema.properties.limit.maximum).toBe(50);
          expect(tools[0].inputSchema.properties.cursor.type).toBe("string");
          expect(JSON.stringify(tools[0])).not.toMatch(
            /\$schema|9007199254740991/,
          );
        }
        expect(!!tools.at(-1).title).toBe(structured);
        expect(!!tools.at(-1).annotations).toBe(v >= "2025-03-26");
        expect(!!tools.at(-1).outputSchema).toBe(structured);
        const result = await call("tools/call", { name, arguments: args });
        expect(result.isError, JSON.stringify(result.content)).not.toBe(true);
        const value = JSON.parse(result.content[0].text);
        if (count === 3) {
          expect(value.total).toBe(custom ? 1 : 51);
          expect(value.nextCursor).toBe(custom ? undefined : "20");
          expect(value).not.toHaveProperty("limits");
        }
        if (custom) expect(value.tools).toHaveLength(1);
        if (structured) expect(result.structuredContent).toEqual(value);
        else expect(result).not.toHaveProperty("structuredContent");
        const feedback = await call("tools/call", {
          name: "submit_feedback",
          arguments: {
            ...(count === 3 ? { service: "hub" } : {}),
            kind: "bug",
            summary: "搜索结果不正确",
            detail: "搜索结果完全不相关，请检查",
          },
        });
        expect(feedback.isError).toBe(false);
        expect(!!feedback.structuredContent).toBe(structured);
        if (count === 3) {
          const script = await call("tools/call", {
            name: "run_code",
            arguments: {
              code: "print(42);return hub.api().reduce((n,s)=>n+s.count,0)",
            },
          });
          expect(JSON.parse(script.content[0].text)).toEqual({
            value: value.total,
            logs: ["42"],
          });
          expect(!!script.structuredContent).toBe(structured);
        }
      }
      const client = new Client({ name: "fixture", version: "1" });
      try {
        await client.connect(
          new StreamableHTTPClientTransport(new URL(url), {
            requestInit: { headers: auth },
            fetch: async (u, init) =>
              mf.dispatchFetch(String(u), init as any) as any,
          }),
        );
        expect(client.getServerVersion()?.name).toBeTruthy();
        expect((await client.listTools()).tools).toHaveLength(count);
        expect(
          (await client.callTool({ name, arguments: args })).structuredContent,
        ).toBeTruthy();
      } finally {
        await client.close();
      }
      const h = { "MCP-Protocol-Version": modern, "Mcp-Method": "tools/list" };
      const p = { _meta: metadata };
      expect(
        (await send("tools/list", { ...h, Authorization: "Bearer " + key }, p))
          .result.cacheScope,
      ).toBe("private");
      expect(
        (await send("tools/list", {})).result.tools.at(-1),
      ).not.toHaveProperty("outputSchema");
      for (const method of [
        "ping",
        "initialize",
        "notifications/initialized",
        "unknown",
      ])
        expect(
          await send(
            method,
            { ...h, "Mcp-Method": method },
            p,
            method.startsWith("notifications/"),
          ),
        ).toMatchObject({ status: 404, error: { code: -32601 } });
      for (const headers of [
        { "Mcp-Method": "tools/list" },
        { "MCP-Protocol-Version": modern },
        { ...h, "Mcp-Method": "tools/call" },
        { ...h, "MCP-Protocol-Version": "bad" },
        { ...h, "MCP-Protocol-Version": "2025-11-25" },
      ] as Record<string, string>[])
        expect(await send("tools/list", headers, p)).toMatchObject({
          status: 400,
          error: { code: -32020 },
        });
      for (const n of [undefined, "different"])
        expect(
          await send(
            "tools/call",
            {
              ...h,
              "Mcp-Method": "tools/call",
              ...(n ? { "Mcp-Name": n } : {}),
            },
            { ...p, name, arguments: args },
          ),
        ).toMatchObject({ status: 400, error: { code: -32020 } });
      for (const _meta of [
        undefined,
        { [prefix + "protocolVersion"]: modern },
        { [prefix + "clientCapabilities"]: {} },
      ])
        expect(await send("tools/list", h, { _meta })).toMatchObject({
          status: 400,
          error: { code: -32602 },
        });
      for (const caps of [{ roots: false }, { sampling: { tools: [] } }]) {
        expect(
          await send("tools/list", h, {
            _meta: { ...metadata, [prefix + "clientCapabilities"]: caps },
          }),
        ).toMatchObject({ status: 400, error: { code: -32602 } });
      }
      for (const invalid of [null, [], false, 0, "x"]) {
        expect(
          await send(
            "tools/call",
            { ...h, "Mcp-Method": "tools/call", "Mcp-Name": name },
            { ...p, name, arguments: invalid },
          ),
        ).toMatchObject({ status: 400, error: { code: -32602 } });
      }
      expect(await send("tools/list", h, {}, true)).toMatchObject({
        status: 400,
        error: { code: -32602 },
      });
      expect(await send("tools/list", h, p, true)).toMatchObject({
        status: 400,
        error: { code: -32600 },
      });
      for (const requested of ["bad", "2030-01-01"]) {
        const future = requested !== "bad";
        expect(
          await send(
            "tools/list",
            { ...(future ? h : {}), "MCP-Protocol-Version": requested },
            future
              ? {
                  _meta: {
                    ...metadata,
                    [prefix + "protocolVersion"]: requested,
                  },
                }
              : {},
          ),
        ).toMatchObject({
          status: 400,
          error: { code: -32022, data: { requested, supported: versions } },
        });
      }
    } finally {
      await mf.dispose();
    }
  },
);
it("workerd: direct feedback contracts and QuickJS attachment, size and execution limits", async () => {
  const { mf, rpc } = await fixture();
  try {
    const auth = {};
    for (const slug of ["tomato-novel", "bilibili", "netease-music"]) {
      const args = {
        kind: "bug",
        summary: "搜索结果不正确",
        detail: "搜索结果完全不相关，请检查",
      };
      for (const invalid of [false, true]) {
        const res = await rpc(
          "/mcp/" + slug,
          auth,
          "submit_feedback",
          invalid ? { ...args, service: slug } : args,
        );
        const { result } = (await res.json()) as any;
        expect(result.isError).toBe(invalid);
        if (invalid) expect(result).not.toHaveProperty("structuredContent");
        else
          expect(result.structuredContent).toEqual(
            JSON.parse(result.content[0].text),
          );
      }
    }

    const run = async (code: string) =>
      ((await (await rpc("/mcp", {}, "run_code", { code })).json()) as any)
        .result;
    const big = await run(
      "try{await hub.tomato_novel.get_hot_search({fixture:'large'})}catch(e){return [e.name,e.message]}",
    );
    expect(big.structuredContent.value).toEqual([
      "ToolError",
      expect.stringMatching(/get_hot_search.*RESULT_TOO_LARGE.*64 KiB/),
    ]);
    const queued = await run(
      "const f=hub.tomato_novel.get_hot_search;return (await Promise.all([f(),f(),f(),f()])).length",
    );
    expect(queued.structuredContent.value).toBe(4);
    const image = await run(
      "return hub.tomato_novel.get_hot_search({fixture:'image'})",
    );
    expect(image.structuredContent.value).toEqual({
      id: 9,
      images: [{ kind: "image", index: 0, mimeType: "image/png" }],
    });
    expect(image.content[1].data).toBe("eA==");
    const discarded = await run(
      "await hub.tomato_novel.get_hot_search({fixture:'image'});hub.images.keep([]);return hub.api({limit:1}).nextCursor",
    );
    expect(discarded.content).toHaveLength(1);
    expect(discarded.structuredContent.value).toBe("1");
    for (const code of [
      "while(true){}",
      "for(let i=0;i<7;i++)await hub.tomato_novel.get_hot_search()",
      "const f=hub.tomato_novel.get_hot_search;await Promise.allSettled(Array.from({length:7},()=>f()))",
    ]) {
      const bad = await run("try{" + code + "}catch{}return 1");
      expect(bad.isError).toBe(true);
      expect(bad.content[0].text).toMatch(/interrupted|limit/);
      const { receipt } = JSON.parse(bad.content[0].text);
      if (code.startsWith("for"))
        expect(receipt).toMatchObject({
          started: 6,
          succeeded: 6,
          failed: 0,
          unconfirmed: 0,
        });
      expect(receipt.calls).toHaveLength(receipt.started);
      expect(bad).not.toHaveProperty("structuredContent");
    }
  } finally {
    await mf.dispose();
  }
}, 30000);
it("workerd: migration, sessions, invites, API keys, custom endpoints, limiter and shared cache", async () => {
  const { mf, db, rpc, forwarded } = await fixture();
  try {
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
    expect((await find(custom, { ...auth, ...bearer })).tools).toHaveLength(1);
    for (const headers of [bearer, {}]) {
      const result = await find("/mcp", headers);
      expect(result.total).toBe(36);
      expect(result.tools).toHaveLength(20);
      expect(result.nextCursor).toBe("20");
      expect(result.notice).toContain("维护");
      expect(JSON.stringify(result)).not.toContain("bilibili");
    }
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
    expect(result.result.structuredContent).toEqual({
      value: { items: [1] },
      logs: [],
    });
    const list = async (path: string) =>
      (
        (await (
          await mf.dispatchFetch(origin + path, {
            method: "POST",
            headers: { ...auth, "MCP-Protocol-Version": "2025-11-25" },
            body: JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              method: "tools/list",
            }),
          })
        ).json()) as any
      ).result.tools;
    const tools = await list(custom);
    expect(tools).toHaveLength(3);
    expect(tools[0].description).toContain("tomato-novel");
    expect(JSON.stringify(tools)).not.toMatch(/bilibili|netease-music/);
    expect((await list("/mcp"))[0].description).not.toContain("bilibili");
    const call = async (name: string, args: object, path = custom) =>
      ((await (await rpc(path, auth, name, args)).json()) as any).result;
    const feedback = {
      service: "tomato-novel",
      kind: "bug",
      summary: "搜索结果不正确",
      detail: "搜索返回了完全无关的书籍",
    };
    for (const t of tools) {
      expect(t.title).toBeTruthy();
      expect(t.annotations.destructiveHint).toBe(false);
      expect(t.inputSchema.additionalProperties).toBe(false);
      expect(t.outputSchema.type).toBe("object");
      const args =
        t.name === "submit_feedback"
          ? feedback
          : t.name === "run_code"
            ? { code: "return 1" }
            : { service: "tomato_novel", query: "TOMATO_novel hot-search" };
      const bad = await call(t.name, { ...args, unexpected: 1 });
      expect(bad.isError).toBe(true);
      expect(bad).not.toHaveProperty("structuredContent");
      const good = await call(t.name, args);
      expect(good.structuredContent).toEqual(JSON.parse(good.content[0].text));
      if (t.name === "search_tools")
        expect(good.structuredContent.tools).toHaveLength(1);
      if (t.name === "submit_feedback")
        expect(good.structuredContent.decision).toBe("duplicate");
    }
    const raw = await call("run_code", {
      code: "console.info(1);console.warn(2);console.error(3);return (await hub.raw.tomato_novel.get_hot_search()).content[0].text",
    });
    expect(raw.structuredContent).toEqual({
      value: '{"items":[1]}',
      logs: ["1", "2", "3"],
    });
    for (const [code, reason] of [
      ["try{await hub.raw.tomato_novel.submit_feedback()}catch{}", "forbidden"],
      ["try{await hub.bilibili.bili_search()}catch{}", "not allowed"],
      ["try{await hub.tomato_novel.get_hot_search({page:2})}catch{}", "429"],
      ["return )", "SyntaxError"],
      ["return null.x", "TypeError"],
      ["x".repeat(8193), "Code exceeds 8 KiB"],
    ]) {
      const bad = await call("run_code", { code });
      expect(bad.isError).toBe(true);
      expect(bad).not.toHaveProperty("structuredContent");
      expect(bad.content[0].text).toContain(reason);
      const { receipt } = JSON.parse(bad.content[0].text);
      if (reason === "429")
        expect(receipt).toMatchObject({
          started: 1,
          failed: 1,
          calls: [
            {
              tool: "tomato-novel.get_hot_search",
              code: "RATE_LIMITED",
              status: "failed",
            },
          ],
        });
      else expect(receipt.started).toBe(0);
    }
    const partial = await call(
      "run_code",
      {
        code: "try{await hub.tomato_novel.get_chapter_digest({})}catch{return 'recovered'}",
      },
      "/mcp",
    );
    expect(partial.structuredContent.value).toBe("recovered");
    expect((await rpc(path, bearer, tool, { page: 2 })).status).toBe(429);
    expect(forwarded()).toBe(1);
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
