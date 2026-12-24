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
async function fixture(interrupt?: {
  path: string;
  started: () => void;
  release: Promise<void>;
}) {
  const bundle = await build({
    stdin: {
      contents: `
 import gateway,{HubLedger} from "./gateway/worker";
 export {HubLedger};
 export default {fetch(r,env,ctx){
 if(new URL(r.url).pathname==="/fixture/neurons")return env.LEDGER.get(env.LEDGER.idFromName("global")).fetch("https://internal/neurons");
 const guard={limit:async()=>({success:true})};if(r.headers.has("X-Test-IP")){r=new Request(r);r.headers.set("CF-Connecting-IP",r.headers.get("X-Test-IP"))}
 const ledger=env.LEDGER.get(env.LEDGER.idFromName("global"));
 if(new URL(r.url).pathname==="/fixture/seed")return (async()=>{
 const post=async(path,data)=>(await ledger.fetch("https://internal/"+path,{method:"POST",body:JSON.stringify(data)})).json();
 const slot=await post("start",{key:"digest",n:200,paid:false,config:{freeDaily:240}});
 await post("finish",{token:slot.token,sent:true});
 const batch=await post("asr",{blocks:[{key:"asr",n:2100}],paid:false});
 return Response.json(await post("finish",{token:batch.jobs[0].token,sent:true}));
 })();
 if(r.headers.has("X-Fail-Second")){
 let starts=0;
 env={...env,LEDGER:{idFromName:()=>1,get:()=>({fetch:(url,init)=>url.endsWith("/start")&&++starts===2?Response.json(null,{status:503}):ledger.fetch(url,init)})}};
 }
 return gateway.fetch(r,{...env,ELEVENLABS_API_KEY:"fixture",AI:{run:async()=>({response:{summary:"小王出门散步遇雨归家。".repeat(9),key_events:["出门","归家"],characters:["小王"],terms:[],cliffhanger:null}})},FEEDBACK_GITHUB_TOKEN:"fixture",FEEDBACK_MINUTE:guard,IP_SALT:"local",LOGIN_MINUTE:guard,EDGE_IP_GUARD:guard,EVENTS:{writeDataPoint(){}}},ctx)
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
        LEDGER: { className: "HubLedger", useSQLite: true },
      },
      bindings: { BILIBILI_ORIGIN_KEY: "fixture" },
      outboundService: async (r) => {
        if (interrupt && new URL(r.url).pathname === interrupt.path) {
          const first = interrupt;
          interrupt = undefined;
          first.started();
          await first.release;
        }
        if (r.url.endsWith("/weapi/register/anonimous"))
          return Response.json(
            { code: 200 },
            {
              headers: [
                ["Set-Cookie", "MUSIC_A=guest; Path=/"],
                ["Set-Cookie", "NMTID=visitor; Path=/"],
              ],
            },
          );
        if (r.url.includes("/api/discovery/simiArtist"))
          return Response.json({
            code: r.headers.get("cookie")?.includes("MUSIC_A=guest")
              ? 200
              : 301,
            artists: [{ id: 2, name: "乙" }],
          });
        if (r.url.endsWith("/api/search/defaultkeyword/get"))
          return Response.json({ code: 200, data: { showKeyword: "热搜" } });
        if (r.url === "https://bili-origin.isok.dev/health")
          return Response.json({ ok: true });
        if (r.url.startsWith("https://api.github.com/"))
          return Response.json(
            r.method === "GET"
              ? ["hub", "tomato-novel", "bilibili", "netease-music"].map(
                  (slug) => ({
                    title: "Edited title",
                    body:
                      "Edited body\n<!-- mcp-hub-feedback:v1:" +
                      sha(
                        JSON.stringify([
                          slug,
                          "bug",
                          "搜索结果不正确",
                          "搜索结果完全不相关,请检查",
                        ]),
                      ) +
                      " -->",
                    number: 7,
                  }),
                )
              : { number: 7 },
          );
        if (r.url === "https://api.elevenlabs.io/v1/speech-to-text") {
          const body = await r.formData();
          if (
            body.get("model_id") !== "scribe_v3" ||
            body.get("tag_audio_events") !== "false" ||
            !body.has("file")
          )
            return new Response(null, { status: 400 });
          return Response.json({
            text: "测试",
            words: [{ type: "word", text: "测试", start: 0, end: 60 }],
          });
        }
        if (r.url.endsWith("/internal/media")) {
          const {
            args: { video },
          } = (await r.json()) as any;
          return Response.json({
            video,
            source: "asr",
            cid: video.slice(2),
            part: 1,
            start: 30,
            duration: 120,
            end: video === "av99" ? 90 : 60,
            language: "zh",
          });
        }
        if (r.url.endsWith("/internal/audio"))
          return new Response(new Uint8Array([1]), {
            headers: { "Content-Type": "audio/mpeg" },
          });
        if (r.url === "https://bili-origin.isok.dev/mcp")
          return bili(await r.json());
        if (
          r.url.includes("/weapi/style-tag/home/song") ||
          r.url.endsWith("/eapi/v2/resource/comments")
        ) {
          const params = new URLSearchParams(await r.text());
          if (
            !params.get("params") ||
            (r.url.includes("/weapi/") &&
              params.get("encSecKey")?.length !== 256)
          )
            return new Response(null, { status: 400 });
          return Response.json({
            code: 200,
            data: {
              song: [{ id: 2, name: "歌曲" }],
              page: { total: 1, more: false },
              comments: [
                { commentId: 1, content: "公开", likedCount: 0, time: 1 },
              ],
              hasMore: false,
            },
          });
        }
        if (r.url.includes("/api/cloudsearch/pc")) {
          const code = Number(new URL(r.url).searchParams.get("s"));
          return [400, 403, 503].includes(code)
            ? new Response(null, { status: code })
            : Response.json({ code });
        }
        if (r.url.startsWith("https://music.163.com/api/"))
          return Response.json({ code: 200, list: [] });
        throw Error("Unexpected origin");
      },
      serviceBindings: {
        TOMATO_NOVEL: async (r) => {
          if (r.url === "https://internal/health")
            return Response.json({ ok: true });
          forwarded++;
          for (const h of ["cookie", "authorization", "x-api-key"])
            expect(r.headers.has(h)).toBe(false);
          const { id, params } = (await r.clone().json()) as any;
          if (params.name === "get_chapter_content") {
            const chapter = {
              item_id: params.arguments.item_id,
              content: "小王出门。下雨了。小王归家。",
              content_decrypted: true,
            };
            return Response.json(
              {
                jsonrpc: "2.0",
                id,
                result: {
                  structuredContent: chapter,
                  content: [{ type: "text", text: JSON.stringify(chapter) }],
                },
              },
              { headers: { "X-MCP-Outcome": "ok" } },
            );
          }
          if (params.arguments?.fixture === "fail")
            return new Response(null, { status: 502 });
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
              result: { content: [{ type: "text", text: "x".repeat(131071) }] },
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
    await db.exec(
      "INSERT INTO users VALUES('old',999,'old','pending',3);INSERT INTO web_sessions VALUES('old','old',4);INSERT INTO api_keys VALUES('old','old','label','prefix','old',2,NULL,NULL);INSERT INTO code_endpoints VALUES('old','old','label','{}',2,3);INSERT INTO runtime_config VALUES('legacy','{}',2,'admin');INSERT INTO admin_audit_logs VALUES('old','admin','action','target',NULL,NULL,1)",
    );
    const tables = [
      "users",
      "web_sessions",
      "api_keys",
      "code_endpoints",
      "runtime_config",
      "admin_audit_logs",
    ];
    const snapshot = () =>
      Promise.all(
        tables.map(
          async (t) => (await db.prepare("SELECT * FROM " + t).all()).results,
        ),
      );
    const before = await snapshot();
    await migrate("0002_credits");
    await migrate("0003_oauth");
    expect(await snapshot()).toEqual([
      [{ ...before[0][0], status: "active", balance: 0 }],
      ...before.slice(1),
    ]);
    await db.exec(
      "INSERT INTO runtime_config VALUES('ipLimit','10000',1,'test')",
    );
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
it("workerd: NetEase encrypted routes, freshness and risk refund", async () => {
  const { mf, rpc, db } = await fixture();
  try {
    const call = async (name: string, args: object) =>
      ((await (await rpc("/mcp/netease-music", {}, name, args)).json()) as any)
        .result;
    expect(
      await call("get_style_catalog", { tag_id: "1020", action: "songs" }),
    ).toMatchObject({
      structuredContent: {
        items: [{ id: "2" }],
        freshness: { cached: false },
      },
    });
    expect(await call("get_comments", { resource_id: "1" })).toMatchObject({
      structuredContent: { items: [{ comment_id: "1" }] },
    });
    const used = async () =>
      await db.prepare("SELECT sum(used) n FROM ip_windows").first("n");
    expect(await used()).toBe(10);
    for (const code of [400, 403, 503, -460, -462, 301, 406]) {
      const result = await call("search", { query: String(code) });
      expect(result.isError).toBe(true);
      expect(JSON.parse(result.content[0].text).code).toBe(
        code === 400
          ? "INVALID_ARGUMENTS"
          : code === 403
            ? "TOOL_NOT_ALLOWED"
            : code === 503
              ? "MAINTENANCE"
              : "REQUEST_FAILED",
      );
    }
    expect(await call("get_songs", { song_ids: [] })).toMatchObject({
      isError: true,
    });
    expect(await used()).toBe(10);
  } finally {
    await mf.dispose();
  }
});
it.each(["/weapi/register/anonimous", "/api/search/defaultkeyword/get"])(
  "workerd: recovers after disconnect during %s",
  async (path) => {
    let started!: () => void, release!: () => void;
    const ready = new Promise<void>((resolve) => {
        started = resolve;
      }),
      gate = new Promise<void>((resolve) => {
        release = resolve;
      });
    const { mf, rpc } = await fixture({ path, started, release: gate });
    try {
      const guest = path.startsWith("/weapi/");
      const controller = new AbortController();
      const args = { artist_id: "8", action: "similar" };
      const first = fetch(
        new URL(guest ? "/mcp/netease-music" : "/api/services", await mf.ready),
        {
          signal: controller.signal,
          ...(guest
            ? {
                method: "POST",
                headers: { "MCP-Protocol-Version": "2025-11-25" },
                body: JSON.stringify({
                  jsonrpc: "2.0",
                  id: 1,
                  method: "tools/call",
                  params: { name: "get_artist", arguments: args },
                }),
              }
            : {}),
        },
      );
      await Promise.race([
        ready,
        first.then((r) => {
          throw Error("unexpected response " + r.status);
        }),
      ]);
      controller.abort();
      await expect(first).rejects.toMatchObject({ name: "AbortError" });
      if (guest) {
        const r = await rpc("/mcp/netease-music", {}, "get_artist", args);
        expect(await r.json()).toMatchObject({
          result: { structuredContent: { items: [{ id: "2" }] } },
        });
      } else {
        const services = await mf.dispatchFetch(origin + "/api/services");
        expect(services.status).toBe(200);
        expect(await services.json()).toMatchObject({
          "netease-music": { status: "online" },
        });
        const health = await mf.dispatchFetch(origin + "/health");
        expect(health.status).toBe(200);
        expect(await health.json()).toMatchObject({ ok: true });
      }
    } finally {
      release();
      await mf.dispose();
    }
  },
);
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
    35,
    "resolve_link",
    { url: "https://fanqienovel.com/page/7663395604340411416" },
  ],
  ["/mcp/bilibili", 33, "resolve_link", { input: "av170001" }],
  ["/mcp/netease-music", 26, "get_charts", {}],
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
      else
        expect(result.structuredContent).toMatchObject({
          decision: "create",
          message: "Created feedback issue #7",
        });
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
      await db.exec("INSERT INTO users VALUES('u',1,'fixture','active',1,0)");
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
            JSON.stringify({ tools: ["bilibili.resolve_link"] }),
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
          const headers: Record<string, string> = {
            "X-Test-IP": "192.0.2." + (versions.indexOf(v) + 1),
          };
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
              "hub.bilibili.resolve_link(args)",
            );
          if (structured)
            expect(tools[0].outputSchema.required).toEqual([
              "items",
              "total",
              "limit",
              "returned",
              "cursor",
              "next_cursor",
            ]);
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
          expect(value.total).toBe(custom ? 1 : 91);
          expect(value.next_cursor).toBe(
            custom ? null : String(value.items.length),
          );
          expect(value).not.toHaveProperty("limits");
        }
        if (custom) expect(value.items).toHaveLength(1);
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
        expect(feedback.isError, JSON.stringify(feedback.content)).toBe(false);
        expect(!!feedback.structuredContent).toBe(structured);
        expect(JSON.parse(feedback.content[0].text)).toMatchObject({
          decision: "duplicate",
          message: "Feedback already tracked in issue #7",
        });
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
          { "X-Test-IP": "192.0.2." + slug.length },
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
    const escaped = await run("return 1;//".padEnd(32768, '"'));
    expect(escaped.structuredContent.value).toBe(1);
    const big = await run(
      "try{await hub.tomato_novel.get_hot_search({fixture:'large'})}catch(e){return [e.name,e.message]}",
    );
    expect(big.structuredContent.value).toEqual([
      "ToolError",
      expect.stringMatching(/get_hot_search.*RESULT_TOO_LARGE.*128 KiB/),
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
      "await hub.tomato_novel.get_hot_search({fixture:'image'});hub.images.keep([]);return hub.api({limit:1}).next_cursor",
    );
    expect(discarded.content).toHaveLength(1);
    expect(discarded.structuredContent.value).toBe("1");
    for (const code of [
      "while(true){}",
      "for(let i=0;i<17;i++)await hub.tomato_novel.get_hot_search()",
      "const f=hub.tomato_novel.get_hot_search;await Promise.allSettled(Array.from({length:17},()=>f()))",
    ]) {
      const bad = await run("try{" + code + "}catch{}return 1");
      expect(bad.isError).toBe(true);
      expect(bad.content[0].text).toMatch(/interrupted|limit/);
      const { receipt } = JSON.parse(bad.content[0].text);
      if (code.startsWith("for"))
        expect(receipt).toMatchObject({
          started: 16,
          succeeded: 16,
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
it("workerd: migration, sessions, API keys, custom endpoints, credits and shared cache", async () => {
  const { mf, db, rpc, forwarded } = await fixture();
  try {
    async function session(uid: string, n: number, status: string) {
      const sid = randomBytes(32).toString("hex");
      await db
        .prepare("INSERT INTO users VALUES(?,?,?,?,1,0)")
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
    await db
      .prepare("INSERT INTO runtime_config VALUES('services',?,1,'test')")
      .bind(
        JSON.stringify({
          bilibili: { enabled: false, maintenanceMessage: "maintenance" },
        }),
      )
      .run();
    const owner = await session("u", 1, "active");

    const second = await session("p", 2, "active");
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

    expect(
      (await create({ ...owner, Origin: "https://invalid.example" })).status,
    ).toBe(403);
    expect((await create({ ...owner, "X-CSRF-Token": "wrong" })).status).toBe(
      403,
    );
    expect((await api("/activate", owner, "POST", {})).status).toBe(404);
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
    expect((await find(custom, { ...auth, ...bearer })).items).toHaveLength(1);
    for (const headers of [bearer, {}]) {
      const result = await find("/mcp", headers);
      expect(result.total).toBe(59);
      expect(result.items.length).toBeGreaterThan(0);
      expect(result.items.length).toBeLessThanOrEqual(20);
      expect(result.next_cursor).toBe(String(result.items.length));
      expect(result.notice).toContain("maintenance");
      expect(JSON.stringify(result)).not.toContain("bilibili");
    }
    const offline = await rpc("/mcp/bilibili");
    expect(offline.status).toBe(503);
    expect(await offline.json()).toMatchObject({
      error: { message: "Service under maintenance; retry later" },
    });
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
    expect(result.result.structuredContent).toMatchObject({
      value: { items: [1], freshness: { cached: true, ttl_sec: 150 } },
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
        expect(good.structuredContent.items).toHaveLength(1);
      if (t.name === "submit_feedback")
        expect(good.structuredContent.decision).toBe("create");
    }
    const raw = await call("run_code", {
      code: "console.info(1);console.warn(2);console.error(3);return (await hub.raw.tomato_novel.get_hot_search()).content[0].text",
    });
    expect(raw.structuredContent.logs).toEqual(["1", "2", "3"]);
    expect(JSON.parse(raw.structuredContent.value)).toMatchObject({
      items: [1],
      freshness: { cached: true, ttl_sec: 150 },
    });
    for (const [code, reason] of [
      ["try{await hub.raw.tomato_novel.submit_feedback()}catch{}", "forbidden"],
      ["try{await hub.bilibili.search()}catch{}", "not allowed"],

      ["return )", "SyntaxError"],
      ["return null.x", "TypeError"],
      ["x".repeat(32769), "Code exceeds 32 KiB"],
    ]) {
      const bad = await call("run_code", { code });
      expect(bad.isError).toBe(true);
      expect(bad).not.toHaveProperty("structuredContent");
      expect(bad.content[0].text).toContain(reason);
      const failure = JSON.parse(bad.content[0].text);
      if (reason === "forbidden" || reason === "not allowed")
        expect(failure.code).toBe("TOOL_NOT_ALLOWED");
      expect(failure.receipt.started).toBe(0);
    }
    const uncaught = await call(
      "run_code",
      { code: "await hub.tomato_novel.get_chapter_digest({})" },
      "/mcp",
    );
    expect(JSON.parse(uncaught.content[0].text).code).toBe("INVALID_ARGUMENTS");
    const partial = await call(
      "run_code",
      {
        code: "try{await hub.tomato_novel.get_chapter_digest({})}catch{return 'recovered'}",
      },
      "/mcp",
    );
    expect(partial.structuredContent.value).toBe("recovered");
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

import {
  reserve,
  settleHold,
  skipFreePool,
  wallet,
  network,
} from "../../gateway/policy/credits";
it("D1: conditional waterfall, reverse refunds, expiry and concurrent overdraft", async () => {
  const { db, mf } = await fixture();
  try {
    expect(network("2001:db8:0:1234::1")).toBe(
      network("2001:0db8:0:1234:1234::5"),
    );
    expect(network("127.0.0.1")).toBe("127.0.0.1");
    const actor = { userId: "old", ipHash: "shared" };
    const now = 600001;
    const state = async (t = now) =>
      wallet(db as unknown as D1Database, "old", "shared", 150, t);
    const take = (cost: number, t = now) =>
      reserve(db as unknown as D1Database, actor, "digest", cost, 150, {
        open: true,
        now: t,
      });
    await db.exec("UPDATE users SET balance=100");
    await reserve(
      db as unknown as D1Database,
      { ipHash: "shared" },
      "local",
      100,
      150,
      { now },
    );
    await expect(take(151)).rejects.toThrow("BUDGET_EXHAUSTED");
    expect(await state()).toMatchObject({ balance: 100, used: 100 });
    const hold = await take(120);
    expect(hold).toMatchObject({ free_held: 50, paid_held: 70 });
    expect(await state()).toMatchObject({ balance: 30, used: 150 });
    const settle = (h: typeof hold, n: number, t = now) =>
      settleHold(db as unknown as D1Database, h, n, t);
    expect(
      await Promise.all([settle(hold, 60), settle(hold, 60)]).then((a) =>
        a.sort(),
      ),
    ).toEqual([0, 10]);
    expect(await state()).toMatchObject({ balance: 90, used: 150 });
    const next = now + 300000;
    await settle(await take(200, next), 12, next);
    expect(await state(next)).toMatchObject({ balance: 90, used: 12 });
    const cross = await take(200, next + 250000);
    await settle(cross, 1, next + 300000);
    expect(await state(next + 300000)).toMatchObject({ balance: 90, used: 0 });
    const orphan = await take(210, next + 300000);
    expect(await state(next + 480000)).toMatchObject({ balance: 90, used: 0 });
    expect(await settle(orphan, 210, next + 480000)).toBe(0);
    expect(
      await db
        .prepare("SELECT status FROM credit_holds WHERE id=?")
        .bind(orphan.id)
        .first("status"),
    ).toBe("expired");
    const results = await Promise.allSettled(
      Array.from({ length: 24 }, () => take(20, next + 480000)),
    );
    expect(results.filter((x) => x.status === "fulfilled")).toHaveLength(12);
    expect(await state(next + 480000)).toMatchObject({ balance: 0, used: 150 });
    expect((await take(240, next + 660000)).paid_held).toBe(90);
  } finally {
    await mf.dispose();
  }
});
async function member(
  db: Awaited<ReturnType<typeof fixture>>["db"],
  limit: number,
  balance: number,
) {
  const key =
    "mcp_live_" +
    randomBytes(6).toString("base64url") +
    "_" +
    randomBytes(24).toString("base64url");
  await db.batch([
    db
      .prepare("UPDATE runtime_config SET value_json=? WHERE key='ipLimit'")
      .bind(String(limit)),
    db.prepare("UPDATE users SET balance=?").bind(balance),
    db.prepare("UPDATE api_keys SET key_hash=?").bind(sha(key)),
  ]);
  return { "X-API-Key": key };
}
it("D1: sandbox writes survive disconnect; refunds, expiry and rollback reconcile without flush", async () => {
  const { db, mf } = await fixture();
  try {
    await member(db, 0, 300);
    const d = db as unknown as D1Database,
      actor = { userId: "old", ipHash: "ip" },
      runId = crypto.randomUUID();
    const state = async (delta: number) => {
      const rows = (await db.prepare("SELECT * FROM credit_ledger").all())
        .results;
      expect(rows).toHaveLength(delta ? 1 : 0);
      if (delta)
        expect(rows[0]).toMatchObject({
          id: runId,
          delta,
          balance_after: 300 + delta,
          note: expect.stringContaining("run_code"),
        });
      expect(
        await db.prepare("SELECT balance FROM users").first("balance"),
      ).toBe(300 + delta);
    };
    const zero = await reserve(d, actor, "origin", 15, 0, {
      runId: crypto.randomUUID(),
    });
    await settleHold(d, zero, 0);
    await state(0);
    await reserve(d, actor, "run_code", 10, 0, { runId });
    await state(-10);
    const child = await reserve(d, actor, "origin", 15, 0, { runId });
    await state(-25);
    await settleHold(d, child, 0);
    await state(-10);
    const ai = await reserve(d, actor, "digest", 105, 50, {
      runId,
      open: true,
    });
    await state(-65);
    expect(await skipFreePool(d, ai)).toBe(true);
    await state(-115);
    await settleHold(d, ai, 5);
    await settleHold(d, ai, 5);
    await state(-15);
    const now = Date.now();
    await reserve(d, actor, "asr", 110, 0, { runId, open: true, now });
    await state(-125);
    await wallet(d, "old", "ip", 0, now + 180000);
    await state(-15);
    await db
      .prepare(
        "CREATE TRIGGER reject_summary BEFORE UPDATE ON credit_ledger BEGIN SELECT RAISE(ABORT,'blocked'); END",
      )
      .run();
    await expect(
      reserve(d, actor, "origin", 15, 0, { runId }),
    ).rejects.toThrow();
    await state(-15);
    await db.exec("DROP TRIGGER reject_summary");
  } finally {
    await mf.dispose();
  }
});
it("workerd: failed second digest retains sent Neurons but refunds the batch and publishes nothing", async () => {
  const { db, rpc, mf } = await fixture();
  try {
    const auth = await member(db, 0, 300),
      path = "/mcp/tomato-novel",
      item_ids = ["100001", "100002"];
    const failed = await rpc(
      path,
      { ...auth, "X-Fail-Second": "1" },
      "get_chapter_digests",
      { item_ids },
    );
    expect(failed.status).toBe(502);
    expect(await db.prepare("SELECT balance FROM users").first("balance")).toBe(
      300,
    );
    expect(
      await db.prepare("SELECT count(*) n FROM credit_ledger").first("n"),
    ).toBe(0);
    const usage = (await (
      await mf.dispatchFetch(origin + "/fixture/neurons")
    ).json()) as any;
    expect(usage.paidDaily).toBeGreaterThan(0);
    const read = async (max_generate: number) =>
      (
        (await (
          await rpc(path, auth, "get_chapter_digests", {
            item_ids,
            max_generate,
          })
        ).json()) as any
      ).result.structuredContent.counts;
    expect(await read(0)).toMatchObject({ cached: 0, pending: 2 });
    expect(await read(2)).toMatchObject({ generated: 2 });
    expect(await read(0)).toMatchObject({ cached: 2 });
  } finally {
    await mf.dispose();
  }
});
it.each([
  ["digest", 240],
  ["asr", 200],
  ["digest", 200],
] as const)(
  "workerd: switches the entire %s batch before dispatch with free cap %i",
  async (kind, cap) => {
    const { db, rpc, mf } = await fixture();
    try {
      const auth = await member(db, 150, 300);
      await db
        .prepare("INSERT INTO runtime_config VALUES('freeDaily',?,1,'test')")
        .bind(String(cap))
        .run();
      const usage = async () =>
        (await (
          await mf.dispatchFetch(origin + "/fixture/neurons")
        ).json()) as any;
      expect(
        await (await mf.dispatchFetch(origin + "/fixture/seed")).json(),
      ).toBe(true);
      expect((await usage()).freeDaily).toBe(200);
      const res =
        kind === "asr"
          ? await rpc("/mcp/bilibili", auth, "get_transcript", {
              video: "av99",
            })
          : await rpc("/mcp/tomato-novel", auth, "get_chapter_digests", {
              item_ids: ["100001", "100002"],
            });
      const value = ((await res.json()) as any).result.structuredContent;
      expect(
        kind === "asr" ? value.charged_minutes : value.counts.generated,
      ).toBe(2);
      const after = await usage();
      expect(after.freeDaily).toBe(200);
      if (kind === "asr") expect(after.paidDaily).toBe(0);
      else expect(after.paidDaily).toBeGreaterThan(40);
      expect(
        await db.prepare("SELECT balance FROM users").first("balance"),
      ).toBe(kind === "asr" ? 90 : 95);
      expect(
        await db.prepare("SELECT sum(used) n FROM ip_windows").first("n"),
      ).toBe(0);
    } finally {
      await mf.dispose();
    }
  },
);
it.each(["try{await f()}catch{}", "await Promise.allSettled([f()])"])(
  "workerd: budget cannot be swallowed by %s",
  async (attempt) => {
    const { db, rpc, mf } = await fixture();
    try {
      const auth = await member(db, 12, 12);
      const call = async (code: string) =>
        ((await (await rpc("/mcp", auth, "run_code", { code })).json()) as any)
          .result;
      await call("return 1");
      expect(
        (await db.prepare("SELECT * FROM credit_ledger").all()).results,
      ).toHaveLength(0);
      const r = await call(
        "const f=()=>hub.tomato_novel.get_hot_search({page:99});" +
          attempt +
          ";return 'escaped'",
      );
      expect(r.isError).toBe(true);
      expect(r.content[0].text).toContain("BUDGET_EXHAUSTED");
      expect(
        (
          await db
            .prepare("SELECT delta,balance_after FROM credit_ledger")
            .all()
        ).results,
      ).toEqual([{ delta: -8, balance_after: 4 }]);
      await db.exec("UPDATE users SET balance=100");
      await call(
        "await hub.tomato_novel.get_hot_search({page:2});return hub.tomato_novel.get_hot_search({page:3})",
      );
      expect(
        (
          await db
            .prepare(
              "SELECT delta,balance_after FROM credit_ledger ORDER BY rowid",
            )
            .all()
        ).results,
      ).toEqual([
        { delta: -8, balance_after: 4 },
        { delta: -30, balance_after: 70 },
      ]);
      const res = await rpc("/mcp/tomato-novel", auth, "get_hot_search", {
        fixture: "fail",
      });
      expect(res.status).toBe(502);
      expect(
        await db.prepare("SELECT balance FROM users").first("balance"),
      ).toBe(70);
    } finally {
      await mf.dispose();
    }
  },
);
it("workerd: mixed ASR Credits leave both Neurons pools untouched", async () => {
  const { db, rpc, mf } = await fixture();
  try {
    const auth = await member(db, 1, 250);
    const res = await rpc("/mcp/bilibili", auth, "get_transcript", {
      video: "av1",
    });
    expect(((await res.json()) as any).result).toMatchObject({
      structuredContent: { charged_minutes: 1 },
    });
    expect(
      await (await mf.dispatchFetch(origin + "/fixture/neurons")).json(),
    ).toEqual({ freeDaily: 0, paidDaily: 0 });
    expect(await db.prepare("SELECT balance FROM users").first("balance")).toBe(
      141,
    );
  } finally {
    await mf.dispose();
  }
});
it("workerd: exhausted free pool requires full payment for new inference", async () => {
  const { db, rpc, mf } = await fixture();
  try {
    const auth = await member(db, 150, 0);
    await db.exec(
      "INSERT INTO runtime_config VALUES('freeDaily','0',1,'test')",
    );
    const call = async (h: Record<string, string>) =>
      (
        (await (
          await rpc("/mcp/tomato-novel", h, "get_chapter_digest", {
            item_id: "100001",
          })
        ).json()) as any
      ).result.structuredContent;
    expect((await call({})).source).toBe("fallback");
    expect((await call(auth)).source).toBe("fallback");
    await db.exec("UPDATE users SET balance=250");
    expect((await call(auth)).source).toBe("ai");
    expect(await db.prepare("SELECT balance FROM users").first("balance")).toBe(
      145,
    );
    expect((await call(auth)).cached).toBe(true);
    expect(await db.prepare("SELECT used FROM ip_windows").first("used")).toBe(
      15,
    );
    const usage = (await (
      await mf.dispatchFetch(origin + "/fixture/neurons")
    ).json()) as Record<string, number>;
    expect(usage.paidDaily).toBeGreaterThan(0);
    expect(usage.freeDaily).toBe(0);
  } finally {
    await mf.dispose();
  }
});

it("workerd: anonymous fixed and variable share /64, zero ledger, retry and exhausted wallet", async () => {
  const { db, rpc, mf } = await fixture();
  try {
    const auth = await member(db, 15, 0);
    const path = "/mcp/tomato-novel";
    const first = { "X-Test-IP": "2001:db8:1:2::1" },
      second = { "X-Test-IP": "2001:db8:1:2::2" };
    const anon = await rpc(path, first, "get_hot_search");
    expect(anon.status).toBe(200);
    await anon.text();
    const hit = await rpc(path, { ...auth, ...second }, "get_hot_search");
    expect(hit.headers.get("X-MCP-Cache")).toBe("hit");
    const blocked = await rpc(path, second, "get_hot_search", { page: 2 });
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect(await db.prepare("SELECT used FROM ip_windows").first("used")).toBe(
      11,
    );
    expect(
      await db.prepare("SELECT count(*) n FROM credit_ledger").first("n"),
    ).toBe(0);
    const pricing = await mf.dispatchFetch(origin + "/api/pricing");
    expect(pricing.headers.get("Cache-Control")).toContain("max-age=60");
    expect(await pricing.json()).toMatchObject({
      ipLimit: 15,
      prices: { hit: 1, chapter: 100 },
    });
  } finally {
    await mf.dispose();
  }
});
