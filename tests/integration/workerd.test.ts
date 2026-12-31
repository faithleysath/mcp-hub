import { migrate, bindings } from "../migrations";
import { companionNames } from "../../gateway/mcp/protocol";
import { measureSearchPage } from "../../shared/search-budget";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { compatibility } from "../integration/harness";
import { it, expect } from "vitest";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { build } from "esbuild";
import { readFileSync, writeFileSync } from "node:fs";
import { gunzipSync, inflateSync } from "node:zlib";
import { clipAac } from "../../servers/netease-music/audio/aac";
import { BufferSource, Input, MP4 } from "mediabunny";
import {
  randomBytes,
  createHash,
  createCipheriv,
  createDecipheriv,
} from "node:crypto";
const REGKEY_B64 = (() => {
  const iv = Buffer.alloc(16, 7);
  const key = Buffer.from("0123456789abcdef", "utf8");
  const master = Buffer.from("ac25c67ddd8f38c1b37a2348828e222e", "hex");
  const c = createCipheriv("aes-128-cbc", master, iv);
  return Buffer.concat([iv, c.update(key), c.final()]).toString("base64");
})();
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const origin = "https://mcp.isok.dev";
import { createAppAccountPort } from "../../gateway/policy/app-accounts";
import { accountSchemas } from "../../servers/netease-music/account/workflow";
const fixtureKey = Buffer.from(
  Uint8Array.from({ length: 32 }, (_, i) => (i * 3 + 11) & 255),
).toString("base64");
async function fixture(
  music?: (r: {
    url: string;
    headers: { has(name: string): boolean; get(name: string): string | null };
    arrayBuffer(): Promise<ArrayBuffer>;
  }) => Promise<Response>,
  disableFiles = false,
) {
  const bundle = await build({
    ...(disableFiles
      ? {
          stdin: {
            resolveDir: process.cwd(),
            contents:
              'import {policy} from "./shared/policy"; policy.services.files={enabled:false}; export {default, TomatoRuntimeDO} from "./gateway/worker";',
          },
        }
      : { entryPoints: ["gateway/worker.ts"] }),
    platform: "node",
    external: ["cloudflare:*"],
    plugins: [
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
  const worker = bundle.outputFiles[0];
  if (!worker) throw Error("Worker bundle missing");
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: [
        {
          type: "ESModule",
          path: "worker.mjs",
          contents: worker.text,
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
      outboundService: async (r) => {
        if (music && /\.(163\.com|127\.net)$/.test(new URL(r.url).hostname))
          return music(r);
        if (r.url === "https://source.example.com/document")
          return new Response("%PDF-fixture");
        if (r.url === "https://source.example.com/large")
          return new Response(new Uint8Array(5242881));
        if (r.url.includes("/service/2/device_register/"))
          return Response.json({
            device_id_str: "7123456789012345678",
            install_id_str: "8123456789012345678",
          });
        if (r.url.includes("/service/2/app_alert_check/"))
          return Response.json({ message: "success" });
        if (r.url.includes("/reading/user/privilege/add/v/"))
          return Response.json({ code: 0 });
        if (r.url.includes("/reading/crypt/registerkey"))
          return Response.json({
            code: 0,
            data: { key: REGKEY_B64, keyver: 1 },
          });
        if (r.url.includes("/reading/bookapi/search/tab/v")) {
          const big = new URL(r.url).searchParams.get("query") === "BIG";
          const n = big ? 50 : 3;
          const data = Array.from({ length: n }, (_, i) => ({
            book_data: {
              book_id: String(7422707296066604000n + BigInt(i)),
              book_name: "测试书" + i,
              author: "作者甲",
              abstract: big ? "长".repeat(2000) : "短简介",
            },
          }));
          return Response.json({ code: 0, search_tabs: [{ data }] });
        }
        throw Error("Unexpected origin");
      },
      d1Databases: bindings,
      r2Buckets: ["FILES", "LIBRARY"],
      durableObjects: {
        TOMATO_RUNTIME: { className: "TomatoRuntimeDO", useSQLite: true },
      },
      bindings: {
        CREDENTIAL_ENC_KEY: fixtureKey,
        R2_ACCOUNT_ID: "a".repeat(32),
        R2_ACCESS_KEY_ID: "fixture",
        R2_SECRET_ACCESS_KEY: "fixture",
      },
    }),
  );
  try {
    const db = await mf.getD1Database("DB");
    for (const binding of bindings)
      await migrate(await mf.getD1Database(binding), binding);
    await db.exec(
      "INSERT INTO oauth_clients VALUES('client',0,'test','[]','none',NULL,0)",
    );
    const tokens = new Map<string, string>();
    for (const path of ["/mcp", ...catalog.map((e) => "/mcp/" + e.slug)]) {
      const token = "mcp_oat_" + randomBytes(32).toString("base64url");
      tokens.set(path, token);
      await db
        .prepare(
          "INSERT INTO oauth_grants(id,client_id,resource,scope,redirect_uri,challenge,created_at,expires_at,last_used_at) VALUES(?,'client',?,'mcp:use','','',0,9999999999999,NULL)",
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

    return { mf, oauth, db, rpc };
  } catch (err) {
    await mf.dispose();
    throw err;
  }
}
it.each(["tomato-novel", "files", "ai", "bilibili", "netease-music"])("workerd: %s discovery detail pages stay within the structured budget", async (service) => {
  const { mf, rpc } = await fixture();
  try {
    const expected = catalog
      .find((e) => e.slug === service)!
      .tools.map((t) => service + "." + t.name);
    async function readPage(args: object) {
      const wire = await (
        await rpc("/mcp", {}, "search_tools", { service, ...args })
      ).arrayBuffer();
      const page = JSON.parse(new TextDecoder().decode(wire)).result
        .structuredContent;
      const measurement = measureSearchPage(page, wire);
      expect(measurement.pageBytes).toBeLessThan(24576);
      if ("detail" in args) {
        expect(page.notice).toBeUndefined();
        for (const item of page.items) {
          expect(item).toMatchObject({
            call: expect.stringMatching(/^hub\./),
            inputSchema: { type: "object" },
            output: expect.any(String),
          });
          for (const k of ["signature", "outputSchema", "input"])
            expect(item).not.toHaveProperty(k);
        }
      } else {
        for (const item of page.items)
          expect(Object.keys(item).sort()).toEqual(["id", "signature", "title"]);
      }
      return {
        ids: page.items.map((i: { id: string }) => i.id) as string[],
        next: page.next_cursor as string | null,
        ...measurement,
      };
    }
    const compact = await readPage({});
    expect(compact.ids.toSorted()).toEqual(expected.toSorted());
    const details = [];
    for (const id of expected) {
      const result = await readPage({ detail: true, tool: id });
      expect(result.ids).toEqual([id]);
      details.push(result);
    }
    const pages = [],
      seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await readPage({
        detail: true,
        ...(cursor ? { cursor } : {}),
      });
      expect(page.ids.length).toBeGreaterThan(0);
      seen.push(...page.ids);
      pages.push(page);
      cursor = page.next;
      expect(seen.length).toBeLessThanOrEqual(expected.length);
    } while (cursor);
    expect(seen.toSorted()).toEqual(expected.toSorted());
    const capture = service === "files"
      ? process.env.FILES_DISCOVERY_CAPTURE
      : service === "tomato-novel"
        ? process.env.TOMATO_DISCOVERY_CAPTURE
        : undefined;
    if (capture)
      writeFileSync(
        capture,
        JSON.stringify({ compact, details, pages }),
      );
  } finally {
    await mf.dispose();
  }
});
it("workerd: logging and compressed payload counters survive D1 triggers and cascade", async () => {
  const { mf, db, rpc } = await fixture();
  try {
    const res = await rpc("/mcp", {}, "run_code", {
      code: "return await hub.ai.echo({message:'hello'})",
    });
    await res.text();
    await expect
      .poll(() =>
        db.prepare("SELECT payload_rows FROM obs_quota").first("payload_rows"),
      )
      .toBe(2);
    const trace = res.headers.get("X-Trace-Id");
    expect(trace).toMatch(/^t_\w{12}$/);
    const quota = await db
      .prepare(
        "SELECT log_rows,payload_rows,payload_bytes,(SELECT sum(stored_bytes) FROM call_payloads) AS bytes FROM obs_quota",
      )
      .first();
    expect(quota).toMatchObject({
      log_rows: 2,
      payload_rows: 2,
      payload_bytes: quota?.bytes,
    });
    expect(Number(quota?.bytes)).toBeGreaterThan(0);
    const {createReport,readReport}=await import("../../gateway/observability/store");
    const storage=db as unknown as D1Database;
    const owner={scopeEndpoint:null,endpoint:"/mcp",credential_id:"test",auth_label:"test",build_version:null,mcp_version:null};
    const report=await createReport(storage,owner,{title:"fixture",summary:"trace",outcome:"suggestion",trace_ids:[trace!]});
    await db
      .prepare("DELETE FROM call_logs WHERE trace_id=?")
      .bind(trace)
      .run();
    expect(await db.prepare("SELECT * FROM obs_quota").first()).toMatchObject({
      log_rows: 0,
      payload_rows: 0,
      payload_bytes: 0,
      evidence_rows:2,
    });
    expect((await readReport(storage,owner,String(report.id)))?.evidence).toHaveLength(2);
  } finally {
    await mf.dispose();
  }
});
it("workerd: discovery-execution via 2025-11-25", async () => {
  const { mf, rpc, oauth, db } = await fixture();
  const pages = [];
  const limit = 5;
  const status = { resourceMismatch: 0, direct: 0, runCode: 0 };
  try {
    for (const path of ["/mcp", "/mcp/ai"]) {
      expect(
        await db
          .prepare("SELECT resource FROM oauth_grants WHERE id=?")
          .bind(path)
          .first("resource"),
      ).toBe(origin + path);
      const response = await mf.dispatchFetch(origin + path, {
        method: "POST",
        headers: { ...oauth(path), "MCP-Protocol-Version": "2025-11-25" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      });
      expect(response.status).toBe(200);
      const tools = JSON.parse(await response.text()).result.tools;
      expect(tools.map((t: { name: string }) => t.name)).toEqual(
        path === "/mcp" ? ["search_tools", "run_code"] : ["echo"],
      );
    }
    const mismatch = await rpc("/mcp/ai", oauth("/mcp"), "echo", {
      message: "ping",
    });
    status.resourceMismatch = mismatch.status;
    expect(mismatch.status).toBe(401);
    const defaultWire = await (await rpc("/mcp")).arrayBuffer();
    const defaultPage = JSON.parse(new TextDecoder().decode(defaultWire)).result
      .structuredContent;
    const initial = measureSearchPage(defaultPage, defaultWire);
    expect(initial.wireBytes).toBeGreaterThan(initial.pageBytes);
    expect(initial.remainingBytes).toBeGreaterThanOrEqual(0);
    const ids: string[] = [];
    let cursor: string | null = null;
    do {
      const response = await rpc("/mcp", {}, "search_tools", {
        limit,
        ...(cursor ? { cursor } : {}),
      });
      expect(response.status).toBe(200);
      const wire = await response.arrayBuffer();
      const page = JSON.parse(new TextDecoder().decode(wire)).result
        .structuredContent;
      const size = measureSearchPage(page, wire);
      expect(size.wireBytes).toBeGreaterThan(size.pageBytes);
      expect(size.remainingBytes).toBeGreaterThanOrEqual(0);
      pages.push(size);
      expect(page.items.length).toBeGreaterThan(0);
      ids.push(...page.items.map((item: { id: string }) => item.id));
      cursor = page.next_cursor;
      expect(cursor).toBe(ids.length < toolCount ? String(ids.length) : null);
    } while (cursor);
    expect(ids.sort()).toEqual(
      catalog.flatMap((e) => e.tools.map((t) => e.slug + "." + t.name)).sort(),
    );
    const direct = await rpc("/mcp/ai", {}, "echo", { message: "ping" });
    const root = await rpc("/mcp", {}, "run_code", {
      code: 'return await hub.ai.echo({message:"ping"})',
    });
    status.direct = direct.status;
    status.runCode = root.status;
    expect([direct.status, root.status]).toEqual([200, 200]);
    const result = JSON.parse(await direct.text()).result.structuredContent;
    expect(result).toMatchObject({ echo: "ping", service: "ai" });
    const viaRoot = JSON.parse(await root.text()).result.structuredContent
      .value;
    for (const value of [result, viaRoot])
      expect(new Date(value.freshness.fetched_at).toISOString()).toBe(
        value.freshness.fetched_at,
      );
    expect(viaRoot).toEqual({
      ...result,
      freshness: {
        ...result.freshness,
        fetched_at: viaRoot.freshness.fetched_at,
      },
    });
  } finally {
    await mf.dispose();
  }
  if (process.env.VERIFY_CAPTURE)
    writeFileSync(
      process.env.VERIFY_CAPTURE,
      JSON.stringify({
        pages,
        limit,
        ...status,
        disposed: true,
        echoMatch: true,
        cursor: "passed",
      }),
      {
        flag: "wx",
      },
    );
});
import { catalog, meta, toolCount } from "../../catalog";
it("workerd: netease-music recognition sends only the chosen window without cookies", async () => {
  const path = "/mcp/netease-music";
  const sent: {
    url: string;
    cookie: boolean;
    zip: (string | null)[];
    body: Buffer;
  }[] = [];
  const { mf, rpc, oauth, db } = await fixture(async (r) => {
    sent.push({
      url: r.url,
      cookie: r.headers.has("cookie"),
      zip: ["content-encoding", "x-mg-zip", "x-aeapi"].map((k) =>
        r.headers.get(k),
      ),
      body: Buffer.from(await r.arrayBuffer()),
    });
    return Response.json({
      code: 200,
      data: {
        result: [
          {
            song: {
              id: 123,
              name: "录音",
              artists: [{ name: "甲" }],
              album: { name: "专辑" },
              private: "opaque",
            },
            startTime: 3123,
          },
        ],
      },
    });
  });
  const call = async (name: string, args: object) =>
    JSON.parse(await (await rpc(path, {}, name, args)).text()).result;
  const put = async (name: string, bytes: Buffer) =>
    (
      await call("put_file", {
        name,
        content: bytes.toString("base64"),
        encoding: "base64",
      })
    ).structuredContent.file.file_id;
  const recognize = (file_id: string, engine = "auto") =>
    call("recognize_track", {
      file_id,
      engine,
      duration_sec: 2,
      offset_sec: 1,
    });
  const decrypt = (bytes: Buffer, key: string) => {
    const cipher = createDecipheriv("aes-128-ecb", Buffer.from(key), null);
    return Buffer.concat([cipher.update(bytes), cipher.final()]);
  };
  try {
    // Two alternating 625 Hz MPEG-2 Layer III frames, 16 kHz mono, 24 kb/s, reservoir disabled.
    const frame = Buffer.alloc(108);
    frame.write(
      "fff338c4000992c60400b80f04f6ff5ff81f30aa25ffab5ff6ff33fccff1fff1a7fffccff4ff5ff2bfebfe2aff1eff08bd7fe5531053514d0b8c40",
      "hex",
    );
    const second = Buffer.alloc(108);
    second.write(
      "fff338c4000992c60400b80f04f7ff57f81f308a257faf4ff7ff3ffcfff1cff1bffffcfff5ff4ff29fe9fe29ff1dff087d5fe5931053514d0b8c40",
      "hex",
    );
    const tag = Buffer.from("4944330400000000000400000000", "hex");
    const audio = await put(
      "tone.mp3",
      Buffer.concat([tag, ...Array(50).fill(Buffer.concat([frame, second]))]),
    );
    expect(
      (
        await rpc(path, oauth("/mcp/files"), "recognize_track", {
          file_id: audio,
        })
      ).status,
    ).toBe(401);

    expect(await recognize(audio)).toMatchObject({
      structuredContent: {
        engine: "fingerprint",
        format: "mp3",
        lane: "anon",
        matches: [{ id: "123", artists: ["甲"], start_time_ms: 3123 }],
      },
    });
    const fp = sent.shift()!;
    expect(fp.cookie).toBe(false);
    expect(fp.url).toBe(
      "https://interface.music.163.com/api/music/audio/match",
    );
    const form = new URLSearchParams(fp.body.toString());
    expect(Object.fromEntries(form)).toMatchObject({
      duration: "2",
      times: "1",
      decrypt: "1",
      algorithmCode: "shazam_v2",
    });
    const decoded = inflateSync(
      decrypt(Buffer.from(form.get("rawdata")!, "base64"), "4B97221F27F02907"),
    );
    expect(decoded.readFloatLE(35)).toBe(2);
    const bins = Array.from({ length: decoded.readUInt32LE(75) }, (_, i) =>
      decoded.readInt32LE(79 + 12 * i),
    );
    expect(bins).toContain(160);
    // AAC-LC silent ADTS frames at 16 kHz.
    const adts = Buffer.from("fff16040017ffc00002007".repeat(80), "hex");
    const m4a = await put("clip.m4a", await clipAac(adts, 0, 4));
    const aac = await put("tagged.aac", Buffer.concat([tag, tag, adts]));
    for (const id of [m4a, aac]) {
      const incompatible = await recognize(id, "fingerprint");
      expect(incompatible.isError).toBe(true);
      expect(JSON.parse(incompatible.content[0].text)).toMatchObject({
        code: "INVALID_ARGUMENTS",
        message: expect.stringContaining("unifymatch"),
      });
    }
    const queries = new Set<string>();
    for (const [id, format, engine] of [
      [m4a, "m4a", "auto"],
      [aac, "aac", "auto"],
      [aac, "aac", "unifymatch"],
      [audio, "mp3", "unifymatch"],
    ] as const) {
      expect((await recognize(id, engine)).structuredContent).toMatchObject({
        format,
        lane: "anon",
        engine: "unifymatch",
        matches: [{ album: "专辑" }],
      });
      const req = sent.shift()!;
      expect(req.cookie).toBe(false);
      expect(req.url).toBe(
        "https://interface3.music.163.com/eapi/music/hum/audio/unifymatch",
      );
      expect(req.zip).toEqual(["gzip", "gzip", "true"]);
      const encrypted = new URLSearchParams(
        gunzipSync(req.body).toString(),
      ).get("params")!;
      const [signed, json, digest] = decrypt(
        Buffer.from(encrypted, "hex"),
        "e82ckenh8dichen8",
      )
        .toString()
        .split("-36cd479b6b5-");
      expect(signed).toBe("/api/music/hum/audio/unifymatch");
      expect(digest).toBe(
        createHash("md5")
          .update("nobody" + signed + "use" + json + "md5forencrypt")
          .digest("hex"),
      );
      const payload = JSON.parse(json!);
      expect(payload).toMatchObject({
        recordAudioFormat: format === "mp3" ? "WAV" : "AAC",
        recordType: 10,
        algorithmCode: "ASR",
        algorithmVer: "1.0.0",
        identifyTab: "0",
        sceneParams: '{"code":2}',
        duration: 2,
      });
      expect(payload).not.toHaveProperty("audioSceneInformation");
      expect(queries.has(payload.queryId)).toBe(false);
      queries.add(payload.queryId);
      const clip = Buffer.from(payload.recordAudio, "base64");
      if (format === "mp3") {
        expect(clip.toString("ascii", 8, 12)).toBe("WAVE");
        expect(clip.readUInt32LE(40) / clip.readUInt32LE(28)).toBe(2);
        continue;
      }
      const input = new Input({
        formats: [MP4],
        source: new BufferSource(clip),
      });
      try {
        expect(await input.computeDuration()).toBeCloseTo(2, 0);
      } finally {
        input.dispose();
      }
    }
    await db
      .prepare(
        "UPDATE files SET size_bytes=8388609,max_bytes=8388609 WHERE id=?",
      )
      .bind(audio)
      .run();
    const large = await recognize(audio);
    expect(JSON.parse(large.content[0].text).code).toBe("LIMIT_EXCEEDED");
    expect(sent).toHaveLength(0);
  } finally {
    await mf.dispose();
  }
});

it("workerd: netease-music companion files share storage, quota and resource boundaries", async () => {
  const { mf, rpc, oauth, db } = await fixture();
  const path = "/mcp/netease-music";
  const call = async (name: string, args: object) =>
    JSON.parse(await (await rpc(path, {}, name, args)).text()).result;
  try {
    for (const [to, from] of [
      [path, "/mcp/files"],
      ["/mcp/files", path],
      [path, "/mcp"],
    ] as const)
      expect(
        (
          await rpc(to, oauth(from), "put_file", {
            name: "a.txt",
            content: "abc",
          })
        ).status,
      ).toBe(401);
    for (const [to, name] of [
      ["/mcp/tomato-novel", "put_file"],
      [path, "delete_files"],
      [path, "list_files"],
      [path, "list_links"],
      ["/mcp/tomato-novel", "list_links"],
    ] as const)
      expect(
        JSON.parse(await (await rpc(to, {}, name)).text()).error.code,
      ).toBe(-32602);
    await db
      .prepare("UPDATE oauth_grants SET scope='offline_access' WHERE id=?")
      .bind(path)
      .run();
    expect(
      (await rpc(path, {}, "put_file", { name: "a.txt", content: "abc" }))
        .status,
    ).toBe(401);
    await db
      .prepare(
        "UPDATE oauth_grants SET scope='mcp:use offline_access' WHERE id=?",
      )
      .bind(path)
      .run();
    const saved = (await call("put_file", { name: "a.txt", content: "abc" }))
      .structuredContent;
    expect(saved.file.source_service).toBe("files");
    expect(saved.link).toBeUndefined();
    const ref = { file_id: saved.file.file_id };
    expect(
      (await call("get_file", ref)).structuredContent.file.size_bytes,
    ).toBe(3);
    expect(
      (await call("create_link", ref)).structuredContent.link.link_id,
    ).toBeTruthy();
    expect(
      (await call("fetch_file", { url: "https://source.example.com/document" }))
        .structuredContent.file.size_bytes,
    ).toBeGreaterThan(0);
    expect(
      (await call("fetch_file", { url: "http://127.0.0.1/" })).isError,
    ).toBe(true);
    const { file_id } = (
      await call("create_upload", {
        name: "b.txt",
        mime_type: "text/plain",
        size_bytes: 3,
      })
    ).structuredContent;
    const key = await db
      .prepare("SELECT object_key FROM files WHERE id=?")
      .bind(file_id)
      .first<string>("object_key");
    const bucket = await mf.getR2Bucket("FILES");
    await bucket.put(key!, "ab");
    const mismatch = await rpc(path, {}, "complete_upload", { file_id });
    expect(mismatch.headers.has("Retry-After")).toBe(false);
    const failed = ((await mismatch.json()) as any).result;
    expect(failed.isError).toBe(true);
    const detail = JSON.parse(failed.content[0].text);
    expect(detail.retryable).toBe(false);
    expect(detail.message).not.toContain("list_files");
    await bucket.put(key!, "abc");
    expect(
      (await call("complete_upload", { file_id })).structuredContent.file
        .file_id,
    ).toBe(file_id);
    await db
      .prepare(
        `WITH RECURSIVE slots(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM slots WHERE n<103)
      INSERT INTO files(id,object_key,name,mime_type,kind,source_service,state,max_bytes,created_at,expires_at,upload_until)
      SELECT 'reserved'||n,'pending/'||n,name,mime_type,kind,source_service,'pending',min(104857600,10737418240-(n-1)*104857600-(SELECT sum(max_bytes) FROM files)),created_at,expires_at,upload_until FROM slots,files WHERE id=?`,
      )
      .bind(file_id)
      .run();
    for (const to of [path, "/mcp/files"]) {
      const result = JSON.parse(
        await (
          await rpc(to, {}, "put_file", { name: "a.txt", content: "x" })
        ).text(),
      ).result;
      expect(JSON.parse(result.content[0].text).code).toBe("LIMIT_EXCEEDED");
    }
  } finally {
    await mf.dispose();
  }
});

it("workerd: netease-music binds verified media once without links or forwarded sessions", async () => {
  const path = "/mcp/netease-music",
    calls: string[] = [];
  const success = btoa('{"code":200}');
  let owner = 42,
    reject = false,
    short = false,
    callbackRetMsg: string | undefined = success;
  const { mf, rpc, db } = await fixture(async (r) => {
    const url = new URL(r.url);
    const route = url.pathname;
    calls.push(route);
    if (url.hostname.endsWith(".127.net")) {
      if (
        r.headers.has("cookie") ||
        !r.headers.has("x-nos-token") ||
        url.protocol !== "https:"
      )
        throw Error("bad NOS headers");
      const size = (await r.arrayBuffer()).byteLength;
      if (reject)
        return new Response(null, {
          status: 307,
          headers: { Location: "https://source.example.com/document" },
        });
      const offset = short ? size - 1 : size;
      return Response.json(
        route.startsWith("/yyimgs/")
          ? { offset, callbackRetMsg, context: "fixture", requestId: "fixture" }
          : { offset },
      );
    }
    if (route === "/eapi/v6/playlist/detail")
      return Response.json({ code: 200, playlist: { id: 7, userId: owner } });
    if (route === "/weapi/nos/token/alloc")
      return Response.json({
        code: 200,
        result: {
          objectKey: "object",
          docId: "1234567890123456789",
          resourceId: "9",
          token: "synthetic",
        },
      });
    if (route === "/eapi/cloud/upload/check")
      return Response.json({ code: 200, needUpload: true, songId: 8 });
    if (route === "/eapi/upload/cloud/info/v2")
      return Response.json({ code: 200, songId: 11 });
    if (
      [
        "/weapi/playlist/cover/update",
        "/eapi/user/avatar/upload/v1",
        "/eapi/cloud/pub/v2",
      ].includes(route)
    )
      return Response.json({ code: 200 });
    throw Error("unexpected upstream");
  });
  try {
    await createAppAccountPort(
      { DB: db as unknown as D1Database, CREDENTIAL_ENC_KEY: fixtureKey },
      "netease-music",
      accountSchemas,
    ).connectCookie(async () => ({
      account_id: "42",
      display_name: null,
      credentials: { MUSIC_U: "synthetic-only-value" },
    }));
    const call = async (name: string, args: object) =>
      JSON.parse(await (await rpc(path, {}, name, args)).text()).result;
    const put = async (name: string, mime_type: string, content: string) =>
      (await call("put_file", { name, mime_type, content, encoding: "base64" }))
        .structuredContent.file.file_id;
    const png =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
    const file_id = await put("image.png", "image/png", png);
    const cover = { action: "update_cover", playlist_id: "7", file_id };
    owner = 1;
    expect((await call("manage_playlist", cover)).isError).toBe(true);
    expect(calls.splice(0)).toEqual(["/eapi/v6/playlist/detail"]);
    owner = 42;
    const avatar = { action: "update_avatar", file_id, confirm_avatar: true };
    for (const invalid of [
      await put("bad.jpg", "image/jpeg", png),
      await put("bad.png", "image/png", "YWJj"),
    ]) {
      expect(
        (await call("update_library", { ...avatar, file_id: invalid })).isError,
      ).toBe(true);
    }
    await db
      .prepare(
        "UPDATE files SET size_bytes=2097153,max_bytes=2097153 WHERE id=?",
      )
      .bind(file_id)
      .run();
    const oversized = await call("update_library", avatar);
    expect(JSON.parse(oversized.content[0].text).code).toBe("LIMIT_EXCEEDED");
    await db
      .prepare("UPDATE files SET size_bytes=?,max_bytes=? WHERE id=?")
      .bind(
        Buffer.from(png, "base64").length,
        Buffer.from(png, "base64").length,
        file_id,
      )
      .run();
    expect(calls).toEqual([]);
    const image = ["/weapi/nos/token/alloc", "/yyimgs/object"];
    expect((await call("manage_playlist", cover)).structuredContent.id).toBe(
      "7",
    );
    expect(calls.splice(0)).toEqual([
      "/eapi/v6/playlist/detail",
      ...image,
      "/weapi/playlist/cover/update",
    ]);
    expect((await call("update_library", avatar)).structuredContent.id).toBe(
      "42",
    );
    expect(calls.splice(0)).toEqual([...image, "/eapi/user/avatar/upload/v1"]);
    short = true;
    expect((await call("manage_playlist", cover)).isError).toBe(true);
    expect(calls.splice(0)).toEqual(["/eapi/v6/playlist/detail", ...image]);
    short = false;
    for (const invalid of [
      btoa('{"code":403}'),
      undefined,
      "!",
      "A".repeat(4100),
      btoa("invalid"),
    ]) {
      callbackRetMsg = invalid;
      expect((await call("update_library", avatar)).isError).toBe(true);
      expect(calls.splice(0)).toEqual(image);
    }
    callbackRetMsg = success;
    reject = true;
    expect((await call("update_library", avatar)).isError).toBe(true);
    expect(calls.splice(0)).toEqual(image);
    reject = false;
    const song = await put(
      "sample.mp3",
      "audio/mpeg",
      Buffer.from([255, 251, 144, 0, ...Array(413).fill(0)]).toString("base64"),
    );
    expect(
      (
        await call("manage_cloud", {
          action: "upload",
          file_id: song,
          confirm_upload: true,
        })
      ).structuredContent.id,
    ).toBe("11");
    expect(calls).toEqual([
      "/eapi/cloud/upload/check",
      "/weapi/nos/token/alloc",
      "/jd-musicrep-privatecloud-audio-public/object",
      "/eapi/upload/cloud/info/v2",
      "/eapi/cloud/pub/v2",
    ]);
    expect(
      await db.prepare("SELECT count(*) n FROM file_links").first("n"),
    ).toBe(0);
  } finally {
    await mf.dispose();
  }
});

it("workerd: netease-music discovery-execution, playback privacy and uncertain writes", async () => {
  const marker = "synthetic-media-marker";
  let writes = 0,
    plays = 0;
  const { mf, rpc, db, oauth } = await fixture(async (r) => {
    const path = new URL(r.url).pathname;
    if (path === "/eapi/song/enhance/player/url/v1") {
      plays++;
      return Response.json({
        code: 200,
        data: [
          {
            code: 200,
            id: 5,
            url: "https://media.example/" + marker,
            freeTrialInfo: { start: 3, end: 9 },
            level: "standard",
            expi: 60,
            size: 123,
            md5: "synthetic",
          },
        ],
      });
    }
    if (path === "/weapi/msg/private/history")
      return Response.json({
        code: 200,
        more: false,
        msgs: [
          {
            id: 5,
            fromUser: { userId: 6, avatarUrl: "hidden-avatar" },
            msg: JSON.stringify({ msg: marker, ipLocation: "hidden-location" }),
            time: 10,
          },
        ],
      });
    if (path === "/weapi/cloud/user/song/match")
      return Response.json({ code: 400, data: false });
    if (path === "/weapi/playlist/create") {
      writes++;
      return new Response("invalid");
    }
    throw Error("unexpected upstream");
  });
  try {
    const service = "netease-music",
      path = "/mcp/" + service;
    expect((await rpc(path, oauth("/mcp"), "get_account_status")).status).toBe(
      401,
    );
    expect((await rpc("/mcp", oauth(path))).status).toBe(401);
    const probe = await rpc(path, {}, "get_account_status");
    expect(
      JSON.parse(await probe.text()).result.structuredContent,
    ).toMatchObject({ connected: false, snapshots: [] });
    const expected = catalog
      .find((e) => e.slug === service)!
      .tools.map((t) => service + "." + t.name);
    async function discover(args: object) {
      const wire = await (
        await rpc("/mcp", {}, "search_tools", { service, ...args })
      ).arrayBuffer();
      const page = JSON.parse(new TextDecoder().decode(wire)).result
        .structuredContent;
      const measurement = measureSearchPage(page, wire);
      expect(measurement.pageBytes).toBeLessThan(24576);
      expect(measurement.wireBytes).toBeGreaterThan(measurement.pageBytes);
      return {
        ids: page.items.map((t: { id: string }) => t.id) as string[],
        next: page.next_cursor as string | null,
        measurement,
      };
    }
    const compact = await discover({});
    expect(compact.next).toBeNull();
    expect(compact.ids.toSorted()).toEqual(expected.toSorted());
    const details = [];
    for (const id of expected) {
      const result = await discover({ tool: id.split(".")[1], detail: true });
      expect(result.ids).toEqual([id]);
      details.push({ id, ...result.measurement });
    }
    const pages = [],
      seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await discover({
        detail: true,
        ...(cursor ? { cursor } : {}),
      });
      seen.push(...page.ids);
      pages.push(page.measurement);
      cursor = page.next;
      expect(seen.length).toBeLessThanOrEqual(expected.length);
    } while (cursor);
    expect(seen.toSorted()).toEqual(expected.toSorted());
    if (process.env.NETEASE_DISCOVERY_CAPTURE)
      writeFileSync(
        process.env.NETEASE_DISCOVERY_CAPTURE,
        JSON.stringify({ compact: compact.measurement, details, pages }),
      );
    const music = await mf.getD1Database("NETEASE_DB"),
      tomato = await mf.getD1Database("TOMATO_DB");
    await tomato.exec(
      "CREATE TABLE music_sentinel(id INTEGER); INSERT INTO music_sentinel VALUES(1)",
    );
    const port = createAppAccountPort(
      { DB: db as unknown as D1Database, CREDENTIAL_ENC_KEY: fixtureKey },
      service,
      accountSchemas,
    );
    await port.connectCookie(async () => ({
      account_id: "42",
      display_name: null,
      credentials: { MUSIC_U: "synthetic-only-value" },
    }));
    const input = {
      view: "playback_url",
      track_ids: ["5", "5", "7"],
      quality: "lossless",
    };
    const invoke = (root: boolean, name: string, args: object) =>
      root
        ? rpc("/mcp", {}, "run_code", {
            code:
              "return await hub.netease_music." +
              name +
              "(" +
              JSON.stringify(args) +
              ")",
          })
        : rpc(path, {}, name, args);
    for (const root of [false, true]) {
      const messages = await invoke(root, "list_messages", {
        view: "private_history",
        uid: "6",
      });
      expect(messages.headers.get("X-MCP-Cache")).toBe("bypass");
      const raw = await messages.text();
      expect(raw).not.toMatch(/hidden-avatar|hidden-location/);
      const page = JSON.parse(raw).result.structuredContent;
      expect(root ? page.value : page).toMatchObject({
        items: [{ text: marker, author_id: "6" }],
        freshness: { ttl_sec: 0, cached: false },
        next_cursor: null,
      });
      const cloud = await invoke(root, "manage_cloud", {
        action: "match",
        song_id: "1",
        adjust_song_id: "2",
      });
      const error = JSON.parse(
        JSON.parse(await cloud.text()).result.content[0].text,
      );
      expect(error.retryable).toBe(false);
      expect(error.message).toContain('list_library(view="cloud")');
      const res = await invoke(root, "get_track", input);
      expect(res.headers.get("X-MCP-Cache")).toBe("bypass");
      const result = JSON.parse(await res.text()).result;
      const data = root
        ? result.structuredContent.value
        : result.structuredContent;
      expect(data).toMatchObject({
        lane: "user",
        stale: false,
        freshness: { cached: false, ttl_sec: 0 },
        playback: [
          {
            id: "5",
            is_trial: true,
            trial_start_ms: 3000,
            trial_end_ms: 9000,
            actual_quality: "standard",
            size_bytes: 123,
            expires_in_sec: 60,
            md5: "synthetic",
          },
          { id: "7", status: "missing", url: null },
        ],
      });
      expect(data.playback[0].url).toContain(marker);
      const failed = await invoke(root, "manage_playlist", {
        action: "create",
        name: "test",
      });
      expect(failed.headers.has("Retry-After")).toBe(false);
      const failure = JSON.parse(
        JSON.parse(await failed.text()).result.content[0].text,
      );
      expect(failure.retryable).toBe(false);
      expect(JSON.stringify(failure)).toContain("写入结果未确认");
      expect(JSON.stringify(failure)).not.toContain(marker);
    }
    await expect.poll(()=>db.prepare("SELECT count(*) n FROM call_logs l JOIN call_payloads p ON l.id=p.call_id WHERE tool='manage_cloud' AND upstream_code IS NOT NULL AND failure_stage LIKE 'music.%' AND d1_rows_read>0 AND spans_json LIKE '%music.cache.user%'").first("n")).toBe(2);
    await expect.poll(()=>db.prepare("SELECT count(*) n FROM call_logs l JOIN call_payloads p ON l.id=p.call_id WHERE tool='manage_playlist' AND spans_json LIKE '%music.lock.acquired%'").first("n")).toBe(2);
    expect(plays).toBe(2);
    expect(writes).toBe(2);
    for (const [database, tables] of [
      [
        music,
        ["netease_app_state", "netease_cache", "netease_playlist_snapshots"],
      ],
      [
        db,
        [
          "call_logs",
          "usage_events",
          "usage_daily",
          "app_accounts",
          "app_auth_sessions",
        ],
      ],
    ] as const) {
      for (const table of tables) {
        const rows = await database.prepare("SELECT * FROM " + table).all();
        expect(JSON.stringify(rows.results).includes(marker)).toBe(false);
        if (["netease_cache", "netease_playlist_snapshots"].includes(table))
          expect(rows.results).toEqual([]);
      }
    }
    expect(
      await tomato.prepare("SELECT id FROM music_sentinel").first("id"),
    ).toBe(1);
  } finally {
    await mf.dispose();
  }
});

const placeholders = catalog
  .filter((e) => e.tools.map((t) => t.name).join() === "echo")
  .map((e) => e.slug);
it.each(placeholders)(
  "workerd: %s echoes exact text and rejects invalid arguments",
  async (service) => {
    const { mf, rpc } = await fixture();
    try {
      const call = async (args: object) =>
        ((await (await rpc("/mcp/" + service, {}, "echo", args)).json()) as any)
          .result;
      for (const message of ["", " 你好 🌿\n"]) {
        const result = await call({ message });
        expect(result.structuredContent).toEqual({
          echo: message,
          service,
          freshness: expect.objectContaining({ cached: false }),
        });
      }
      for (const args of [{}, { message: 1 }, { message: "ping", extra: true }])
        expect((await call(args)).isError).toBe(true);
    } finally {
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
const modern = "2026-07-28",
  prefix = "io.modelcontextprotocol/";
const metadata = {
  [prefix + "protocolVersion"]: modern,
  [prefix + "clientCapabilities"]: {},
};

const routes: [string, string, Record<string, unknown>][] = [
  ["/mcp", "search_tools", {}],
];
for (const e of catalog) {
  const path = "/mcp/" + e.slug;
  if (e.slug === "tomato-novel")
    routes.push([
      path,
      "get_book",
      {
        view: "resolve_link",
        url: "https://fanqienovel.com/page/7663395604340411416",
      },
    ]);
  else if (e.slug === "files") routes.push([path, "list_files", {}]);
  else if (e.slug === "netease-music")
    routes.push([
      path,
      "get_catalog_entity",
      { view: "resolve_link", link: "https://music.163.com/song?id=123" },
    ]);
  else if (placeholders.includes(e.slug))
    routes.push([path, "echo", { message: "ping" }]);
  else routes.push([path, "", {}]);
}
it.each(routes)(
  "workerd: six wire versions and SDK v1 at %s",
  async (path, name, args) => {
    const entry = catalog.find((e) => e.slug === path.slice(5));
    const count =
      path === "/mcp"
        ? 2
        : entry!.tools.length +
          ("fileIO" in entry! && entry!.fileIO ? companionNames.size : 0);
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
        if (path === "/mcp") {
          expect(hello.instructions).toContain("search_tools");
          expect(hello.instructions).toContain("run_code");
        }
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
              "service_instructions",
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
        if (!name) continue;
        const result = await call("tools/call", { name, arguments: args });
        expect(result.isError, JSON.stringify(result.content)).not.toBe(true);
        const value = JSON.parse(result.content[0].text);
        if (path === "/mcp") {
          expect(value.total).toBe(toolCount);
          expect(value.service_instructions["tomato-novel"]).toContain(
            meta["tomato-novel"].instructions,
          );
          if (current) {
            const detail = await call("tools/call", {
              name: "search_tools",
              arguments: { tool: "files.delete_files", detail: true },
            });
            expect(detail.structuredContent).toMatchObject({
              service_instructions: { files: meta.files.instructions },
              items: [
                { annotations: { destructiveHint: true, readOnlyHint: false } },
              ],
            });
            const miss = await call("tools/call", {
              name: "search_tools",
              arguments: { service: "files", query: "临时储物柜" },
            });
            expect(miss.structuredContent.notice).toContain("files");
            const typo = await call("tools/call", {
              name: "run_code",
              arguments: { code: "return await hub.files.creat_link({})" },
            });
            expect(typo.isError).toBe(true);
            expect(typo.content[0].text).toMatch(/UNKNOWN_TOOL.*create_link/);
          }
          expect(value.next_cursor).toBe(
            value.total > value.items.length
              ? String(value.items.length)
              : null,
          );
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
        if (name)
          expect(
            (await client.callTool({ name, arguments: args }))
              .structuredContent,
          ).toBeTruthy();
      } finally {
        await client.close();
      }
      const h = { "MCP-Protocol-Version": modern, "Mcp-Method": "tools/list" };
      const p = { _meta: metadata };
      for (const method of ["tools/list", "resources/list", "prompts/list"]) {
        const headers = { ...h, "Mcp-Method": method };
        expect((await send(method, headers, p)).result.resultType).toBe(
          "complete",
        );
        for (const cursor of ["", "unknown", null, 0]) {
          expect(
            (await send(method, headers, { ...p, cursor })).error.code,
          ).toBe(-32602);
        }
      }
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
it("workerd: stores oversized output privately for one hour and restores the envelope", async () => {
  const { mf, rpc } = await fixture();
  try {
    const call = async (name: string, args: object) =>
      ((await (await rpc("/mcp/files", {}, name, args)).json()) as any).result
        .structuredContent;
    const out = (
      (await (
        await rpc("/mcp", {}, "run_code", {
          code: "print('日志');return '中😀'.repeat(8000)",
        })
      ).json()) as any
    ).result;
    expect(out).toMatchObject({
      isError: false,
      structuredContent: { value: null, logs: [], truncated: true },
    });
    const { overflow } = out.structuredContent;
    const { file, text, next_offset } = await call("get_file", {
      file_id: overflow.file_id,
      mode: "text",
    });
    expect(next_offset).toBeNull();
    expect(JSON.parse(text)).toEqual({
      value: "中😀".repeat(8000),
      logs: ["日志"],
    });
    expect(file).toMatchObject({
      source_service: "files",
      expires_at: overflow.expires_at,
      size_bytes: overflow.total_bytes,
      mime_type: "application/json",
    });
    expect(file.expires_at - file.created_at).toBe(3600000);
    expect((await call("list_links", {})).items).toEqual([]);
  } finally {
    await mf.dispose();
  }
});
it("workerd: disabled files leaves no overflow capability", async () => {
  const { mf, rpc } = await fixture(undefined, true);
  try {
    for (const code of [
      "return 'a'.repeat(40000)",
      "await hub.tomato_novel.search_books({query:'BIG',limit:50})",
    ]) {
      const out = (
        (await (await rpc("/mcp", {}, "run_code", { code })).json()) as any
      ).result;
      expect(out.isError).toBe(true);
      const error = JSON.parse(out.content[0].text);
      expect(error.code).toBe("RESULT_TOO_LARGE");
      expect(error).not.toHaveProperty("overflow");
    }
  } finally {
    await mf.dispose();
  }
});
it("workerd: QuickJS attachment, size and execution limits", async () => {
  const { mf, rpc } = await fixture();
  try {
    const run = async (code: string) =>
      ((await (await rpc("/mcp", {}, "run_code", { code })).json()) as any)
        .result;
    for (const size of [128, 256]) {
      const response = await rpc("/mcp/files", {}, "put_file", {
        name: "size.txt",
        content: "x".repeat(size * 1024),
      });
      expect(response.status).toBe(413);
      expect(((await response.json()) as any).error.message).toContain(
        size + " KiB",
      );
    }
    const invalidPage = (
      (await (
        await rpc("/mcp", {}, "search_tools", { cursor: "" })
      ).json()) as any
    ).result;
    expect(invalidPage.isError).toBe(true);
    expect(invalidPage.structuredContent).toBeUndefined();
    expect(JSON.parse(invalidPage.content[0].text).code).toBe(
      "INVALID_ARGUMENTS",
    );
    const input = { encoding: "SECRET", SECRET: "PRIVATE" };
    const direct = await rpc("/mcp/files", {}, "put_file", input);
    const failure = JSON.parse(
      ((await direct.json()) as any).result.content[0].text,
    );
    const badInput = await run(
      "print('PRIVATE');await hub.files.put_file(" +
        JSON.stringify(input) +
        ")",
    );
    const detail = JSON.parse(badInput.content[0].text);
    expect(detail.message).toContain(failure.message);
    expect(detail.message).toMatch(
      /name: 应为 string.*encoding: 应为 utf8\|base64.*未知字段数: 1/,
    );
    expect(detail.receipt.calls).toEqual([
      {
        seq: 1,
        tool: "files.put_file",
        code: "INVALID_ARGUMENTS",
        status: "failed",
      },
    ]);
    expect(JSON.stringify(detail)).not.toMatch(/SECRET|PRIVATE|logs/);
    const db = await mf.getD1Database("DB");
    await expect
      .poll(() =>
        db
          .prepare(
            "SELECT status,error_code FROM call_logs WHERE trace_id=? AND parent_id IS NOT NULL",
          )
          .bind(detail.trace_id)
          .first(),
      )
      .toEqual({ status: "tool_error", error_code: "INVALID_ARGUMENTS" });
    const caught = await run(
      "try{await hub.tomato_novel.post_community({action:'add_book_review'})}catch(e){return e.message}",
    );
    expect(caught.structuredContent.value).toContain("请提供 book_id 和 text");
    expect(caught.structuredContent.failed_calls).toEqual([
      {
        seq: 1,
        tool: "tomato-novel.post_community",
        code: "INVALID_ARGUMENTS",
      },
    ]);
    const escaped = await run("return 1;//".padEnd(32768, '"'));
    expect(escaped.structuredContent.value).toBe(1);
    const big = await run(
      "try{await hub.tomato_novel.search_books({query:'BIG',limit:50})}catch(e){return [e.name,e.message,e.overflow]}",
    );
    expect(big.structuredContent.value).toEqual([
      "ToolError",
      expect.stringMatching(/search_books.*RESULT_TOO_LARGE.*128 KiB/),
      expect.objectContaining({
        file_id: expect.stringMatching(/^f_/),
        mime_type: "application/json",
      }),
    ]);
    const { file_id, total_bytes } = big.structuredContent.value[2];
    await expect.poll(()=>db.prepare("SELECT execution_status,delivery_status,overflow_state,spans_json FROM call_logs l JOIN call_payloads p ON l.id=p.call_id WHERE tool='search_books' AND overflow_files_json LIKE ?").bind("%"+file_id+"%").first()).toMatchObject({execution_status:"ok",delivery_status:"failed",overflow_state:"saved",spans_json:expect.stringContaining("tomato.do.")});
    let offset: number | null = 0,
      text = "";
    do {
      const part: any = (
        (await (
          await rpc("/mcp/files", {}, "get_file", {
            file_id,
            mode: "text",
            offset,
          })
        ).json()) as any
      ).result.structuredContent;
      text += part.text;
      offset = part.next_offset;
    } while (offset !== null);
    expect(Buffer.byteLength(text)).toBe(total_bytes);
    expect(JSON.stringify(JSON.parse(text))).toContain("测试书49");
    const uncaught = await run(
      "await hub.tomato_novel.search_books({query:'BIG',limit:50})",
    );
    expect(uncaught.isError).toBe(true);
    const error = JSON.parse(uncaught.content[0].text);
    expect(error).toMatchObject({
      code: "RESULT_TOO_LARGE",
      overflow: { file_id: expect.stringMatching(/^f_/) },
      receipt: { calls: [{ overflow_file_id: error.overflow.file_id }] },
    });

    const queued = await run(
      "const f=hub.ai.echo;return (await Promise.all([f({message:'ping'}),f({message:'ping'}),f({message:'ping'}),f({message:'ping'})])).length",
    );
    expect(queued.structuredContent.value).toBe(4);
    for (const code of [
      "while(true){}",
      "for(let i=0;i<33;i++)await hub.ai.echo({message:'ping'})",
      "const f=hub.ai.echo;await Promise.allSettled(Array.from({length:33},()=>f({message:'ping'})))",
    ]) {
      const bad = await run("try{" + code + "}catch{}return 1");
      expect(bad.isError).toBe(true);
      expect(bad.content[0].text).toMatch(/中断|上限/);
      const { receipt } = JSON.parse(bad.content[0].text);
      if (code.startsWith("for"))
        expect(receipt).toMatchObject({
          started: 32,
          succeeded: 32,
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
    expect((await call("get_status", {})).limits.fetch_max_bytes).toBe(
      52428800,
    );
    const fetched = await call("fetch_file", {
      url: "https://source.example.com/large",
    });
    expect(fetched.file).toMatchObject({
      name: "download.bin",
      size_bytes: 5242881,
    });
    const partial = await rpc("/mcp", {}, "run_code", {
      code: "const {file}=await hub.files.fetch_file({url:'https://source.example.com/document'});await hub.files.create_link({file_id:file.file_id});throw Error('PRIVATE')",
    });
    const failure = JSON.parse(
      ((await partial.json()) as any).result.content[0].text,
    );
    expect(failure.receipt.calls).toMatchObject([
      {
        seq: 1,
        created_file_id: expect.stringMatching(/^f_/),
        status: "succeeded",
      },
      {
        seq: 2,
        created_link_id: expect.stringMatching(/^l_/),
        status: "succeeded",
      },
    ]);
    expect(JSON.stringify(failure)).not.toMatch(/https|PRIVATE|retry later/i);
    const { file } = await call("put_file", {
      name: "notes.txt",
      content: "中文笔记",
    });
    expect(file.file_id).toMatch(/^f_[0-9a-z]{12}$/);
    const { link } = await call("create_link", { file_id: file.file_id });
    expect(link.link_id).toMatch(/^l_[0-9a-z]{12}$/);
    expect((await call("list_links", {})).items).toContainEqual(
      expect.objectContaining({ link_id: link.link_id }),
    );
    expect(link.url).toMatch(/\/d\/[\w-]{43}$/);
    expect(await call("revoke_link", { link_id: link.link_id })).toMatchObject({
      revoked: 1,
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
        code: "await hub.ai.echo({message:'ping'});return 1",
      })
    ).json()) as any;
    expect(result.result.structuredContent.value).toBe(1);
    const preview = (await (
      await rpc("/mcp", {}, "run_code", {
        code:
          "const {file}=await hub.files.put_file({name:'frame.jpg',mime_type:'image/jpeg',encoding:'base64',content:'/9j/'});" +
          "const raw=await hub.raw.files.get_file({file_id:file.file_id,mode:'image'});" +
          "return [raw.structuredContent.file,raw.structuredContent.file]",
      })
    ).json()) as any;
    expect(preview.result.structuredContent.value).toMatchObject([
      { kind: "image", content_index: 1 },
      { kind: "image", content_index: 1 },
    ]);
    expect(preview.result.content[1]).toEqual({
      type: "image",
      mimeType: "image/jpeg",
      data: "/9j/",
    });
    expect(preview.result.content).toHaveLength(2);
    const images:string[]=[];
    for(let i=0;i<17;i++){
      const saved=await call("put_file",{name:"frame-"+i+".jpg",mime_type:"image/jpeg",encoding:"base64",content:"/9j/"});
      images.push(saved.file.file_id);
    }
    const reloaded=await rpc("/mcp",{},"run_code",{code:"let first;for(const id of "+JSON.stringify(images)+"){const {file}=await hub.files.get_file({file_id:id,mode:'image'});first??=file}return first"});
    expect(JSON.parse(await reloaded.text()).result.content[1]?.data).toBe("/9j/");
    const usage=await mf.getD1Database("DB");
    await expect.poll(()=>usage.prepare("SELECT e.model_or_op,json_extract(e.meta_json,'$.read_bytes') AS bytes FROM usage_events e JOIN call_logs l ON e.call_id=l.id WHERE l.trace_id=? AND l.parent_id IS NULL AND e.model_or_op='class_b'").bind(reloaded.headers.get("X-Trace-Id")).first()).toMatchObject({model_or_op:"class_b",bytes:3});
    const large = (await (
      await rpc("/mcp", {}, "run_code", {
        code: "const {file}=await hub.files.put_file({name:'notes.md',content:'a'.repeat(65536)});return await hub.files.update_file({file_id:file.file_id,append_text:'b'.repeat(65536)})",
      })
    ).json()) as any;
    expect(large.result.structuredContent.value.file.size_bytes).toBe(131072);
    const tooBig=await rpc("/mcp",{},"run_code",{code:"await hub.files.put_file({name:'written.txt',content:'ok'});return 'a'.repeat(40000)"});
    expect(JSON.parse(await tooBig.text()).result.isError).toBe(true);
    const db=await mf.getD1Database("DB");
    await expect.poll(()=>db.prepare("SELECT execution_status,delivery_status,write_effect FROM call_logs WHERE trace_id=? AND parent_id IS NULL").bind(tooBig.headers.get("X-Trace-Id")).first()).toEqual({execution_status:"ok",delivery_status:"failed",write_effect:"applied"});
    expect(
      await call("delete_files", { file_ids: [file.file_id] }),
    ).toMatchObject({ deleted_count: 1 });
  } finally {
    await mf.dispose();
  }
});
it("workerd: files rejects caller-supplied source services", async () => {
  const { mf, rpc } = await fixture();
  try {
    const res = await rpc("/mcp/files", {}, "put_file", {
      name: "test.png",
      content: "abc",
      source_service: "ai",
    });
    expect(((await res.json()) as any).result.content[0].text).toContain(
      "INVALID_ARGUMENTS",
    );
  } finally {
    await mf.dispose();
  }
});
