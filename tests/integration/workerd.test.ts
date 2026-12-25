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
import gateway from "./gateway/worker";
export default {fetch(r,env,ctx){return gateway.fetch(r,{...env,ELEVENLABS_API_KEY:"fixture",AI:{run:async()=>({response:{summary:"小王出门散步遇雨归家。".repeat(9),key_events:["出门","归家"],characters:["小王"],terms:[],cliffhanger:null}})}},ctx)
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
      r2Buckets: ["FILES"],
      bindings: { BILIBILI_ORIGIN_KEY: "fixture" },
      outboundService: async (r) => {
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
          for (const h of ["cookie", "authorization"])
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
    await migrate("0002_phase3");
    await migrate("0003_garden_cleanup");
    await db.exec(
      "INSERT INTO oauth_clients VALUES('client',0,'test','[]','none',NULL,0)",
    );
    const tokens = new Map<string, string>();
    for (const path of [
      "/mcp",
      ...["bilibili", "tomato-novel", "netease-music", "ai", "files"].map(
        (s) => "/mcp/" + s,
      ),
    ]) {
      const token = "mcp_oat_" + randomBytes(32).toString("base64url");
      tokens.set(path, token);
      await db
        .prepare(
          "INSERT INTO oauth_grants VALUES(?,'client',?,'mcp:use','','',0,9999999999999,NULL)",
        )
        .bind(path, origin + path)
        .run();
      await db
        .prepare(
          "INSERT INTO oauth_tokens VALUES(?,?,'access',9999999999999,NULL)",
        )
        .bind(sha(token), path)
        .run();
    }
    const oauth = (path: string) => ({
      Authorization: "Bearer " + tokens.get(path),
    });
    const rpc = (
      path: string,
      headers: Record<string, string> = {},
      name = "search_tools",
      args: object = {},
    ) =>
      mf.dispatchFetch(origin + path, {
        method: "POST",
        headers: {
          ...oauth(path),
          "MCP-Protocol-Version": "2025-11-25",
          ...headers,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      });

    return { mf, oauth, db, rpc, forwarded: () => forwarded };
  } catch (err) {
    await mf.dispose();
    throw err;
  }
}
it("workerd: NetEase encrypted routes, freshness and risk errors", async () => {
  const { mf, rpc } = await fixture();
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
  } finally {
    await mf.dispose();
  }
});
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
import { catalog, toolCount } from "../../catalog";
const routes = [
  ["/mcp", "search_tools", {}],
  [
    "/mcp/tomato-novel",
    "resolve_link",
    { url: "https://fanqienovel.com/page/7663395604340411416" },
  ],
  ["/mcp/bilibili", "resolve_link", { input: "av170001" }],
  ["/mcp/netease-music", "get_charts", {}],
] as const;
it.each(routes)(
  "workerd: six wire versions and SDK v1 at %s",
  async (path, name, args) => {
    const count =
      path === "/mcp"
        ? 2
        : catalog.find((e) => e.slug === path.slice(5))!.tools.length;
    const { mf, oauth } = await fixture();
    const auth = oauth(path);
    try {
      const serverName = path === "/mcp" ? "mcp-hub" : path.slice(5);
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
              expect(msg.result.cacheScope).toBe("private");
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
        if (path === "/mcp")
          expect(hello.instructions).toMatch(/search_tools.*run_code/);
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
        if (path === "/mcp") {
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
        if (path === "/mcp") {
          expect(value.total).toBe(toolCount);
          expect(value.next_cursor).toBe(String(value.items.length));
          expect(value).not.toHaveProperty("limits");
        }
        if (structured) expect(result.structuredContent).toEqual(value);
        else expect(result).not.toHaveProperty("structuredContent");
        if (path === "/mcp") {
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
      expect((await send("tools/list", h, p)).result.cacheScope).toBe(
        "private",
      );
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
it("workerd: QuickJS attachment, size and execution limits", async () => {
  const { mf, rpc } = await fixture();
  try {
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
      images: [
        expect.objectContaining({
          kind: "image",
          content_index: 1,
          mime_type: "image/png",
        }),
      ],
    });
    expect(image.content[1].data).toBe("eA==");
    const discarded = await run(
      "await hub.tomato_novel.get_hot_search({fixture:'image'});return hub.api({limit:1}).next_cursor",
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

it("workerd: file storage, text preview, host-side image handoff and deletion", async () => {
  const { mf, rpc } = await fixture();
  try {
    const call = async (name: string, args: object) =>
      ((await (await rpc("/mcp/files", {}, name, args)).json()) as any).result
        .structuredContent;
    const { file } = await call("put_file", {
      name: "notes.txt",
      content: "中文笔记",
    });
    expect(
      await call("get_file", {
        file_id: file.file_id,
        mode: "text",
        offset: 1,
        max_chars: 2,
      }),
    ).toMatchObject({ text: "文笔", next_offset: 3 });
    const result = (await (
      await rpc("/mcp", {}, "run_code", {
        code: "const a=await hub.tomato_novel.get_hot_search({fixture:'image'});return hub.files.put_file({name:'cover.png',media_handle:a.images[0]})",
      })
    ).json()) as any;
    expect(result.result.structuredContent.value.file).toMatchObject({
      size_bytes: 1,
      mime_type: "image/png",
    });
    expect(result.result.content).toHaveLength(1);
    const preview = (await (
      await rpc("/mcp", {}, "run_code", {
        code:
          "const {file}=await hub.files.put_file({name:'frame.jpg',mime_type:'image/jpeg',encoding:'base64',content:'/9j/'});" +
          "const raw=await hub.raw.files.get_file({file_id:file.file_id,mode:'image'});return [JSON.parse(raw.content[0].text).file.name,raw.content[1]]",
      })
    ).json()) as any;
    expect(preview.result.structuredContent.value).toMatchObject([
      "frame.jpg",
      { kind: "image", content_index: 1 },
    ]);
    expect(preview.result.content[1]).toEqual({
      type: "image",
      mimeType: "image/jpeg",
      data: "/9j/",
    });
    expect(await call("delete_file", { file_id: file.file_id })).toMatchObject({
      deleted: true,
    });
  } finally {
    await mf.dispose();
  }
});
it("workerd: private services reject external image handles", async () => {
  const { mf, rpc } = await fixture();
  try {
    for (const [path, name] of [
      ["/mcp/files", "put_file"],
      ["/mcp/ai", "describe_image"],
    ]) {
      const res = await rpc(path, {}, name, {
        ...(name === "put_file" ? { name: "test.png" } : {}),
        media_handle: {
          $media: "mh_" + "0".repeat(32),
          kind: "image",
          mime_type: "image/png",
          size_bytes: 1,
        },
      });
      expect(((await res.json()) as any).result.content[0].text).toContain(
        "INVALID_ARGUMENTS",
      );
    }
  } finally {
    await mf.dispose();
  }
});
