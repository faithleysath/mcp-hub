import { it, expect } from "vitest";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { randomBytes, createHash } from "node:crypto";
import { headers, registration } from "../packages/node-core/index.ts";

it("workerd: authenticated pairing, hibernating channels, replacement, revoke and private resources", async () => {
  const bundle = await build({
    stdin: {
      contents: `
 import gateway,{UserDO} from "./apps/gateway/index";
 import {personalRpc} from "./apps/gateway/platform/mounts";
 export {UserDO};
 export default {fetch(r,env,ctx){
 const limiter={limit:async()=>({success:true})};
 if(new URL(r.url).pathname==="/personal")return personalRpc(r,env,"u","bilibili-personal");
 if(new URL(r.url).pathname==="/test")return personalRpc(r,env,"u","private");
 return gateway.fetch(r,{...env,LOGIN_MINUTE:limiter,AUTH_MINUTE:limiter},ctx)
 }}
 `,
      resolveDir: process.cwd(),
    },
    platform: "node",
    external: ["cloudflare:*"],
    format: "esm",
    bundle: true,
    write: false,
    loader: { ".wasm": "empty" },
  });
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: bundle.outputFiles[0].text,
      compatibilityDate: "2026-12-16",
      compatibilityFlags: ["nodejs_compat", "global_fetch_strictly_public"],
      d1Databases: ["DB"],
      kvNamespaces: ["OAUTH_KV"],
      durableObjects: { USERS: { className: "UserDO", useSQLite: true } },
    }),
  );
  try {
    const db = await mf.getD1Database("DB");
    for (const name of ["0001_identity", "0002_user_packs", "0003_devices"])
      await db.exec(
        readFileSync(
          "apps/gateway/migrations/" + name + ".sql",
          "utf8",
        ).replaceAll("\n", " "),
      );
    const sid = randomBytes(32).toString("hex"),
      digest = (x: string) => createHash("sha256").update(x).digest("hex");
    await db
      .prepare("INSERT INTO users VALUES('u',1,'local','active',1)")
      .run();
    await db
      .prepare("INSERT INTO web_sessions VALUES(?,'u',?)")
      .bind(digest(sid), Date.now() + 60000)
      .run();
    const origin = "https://mcp.isok.dev",
      auth = {
        Cookie: "__Host-hub=" + sid,
        Origin: origin,
        "X-CSRF-Token": digest("csrf:" + sid),
      };
    const send = (
      path: string,
      init?: Parameters<typeof mf.dispatchFetch>[1],
    ) => mf.dispatchFetch(origin + path, init);
    for (const [key, scope] of [
      ["private", "device:mcp:invoke"],
      ["bilibili-personal", "bilibili:personal:read"],
    ]) {
      const path = "/mcp/me/" + key,
        meta = "/.well-known/oauth-protected-resource" + path;
      const res = await send(path);
      expect(res.status).toBe(401);
      expect(res.headers.get("Cache-Control")).toBe("private, no-store");
      expect(res.headers.get("WWW-Authenticate")).toContain(meta);
      expect(await (await send(meta)).json()).toMatchObject({
        resource: origin + path,
        scopes_supported: [scope],
      });
    }
    const path = "/api/me/devices";
    const post = {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ name: "node" }),
    };
    expect(
      (await send(path, { ...post, headers: { Cookie: auth.Cookie } })).status,
    ).toBe(403);
    const { code } = (await (await send(path, post)).json()) as {
      code: string;
    };
    const { privateKey, body } = registration(code);
    const pair = (data: unknown) =>
      send("/api/devices/pair", { method: "POST", body: JSON.stringify(data) });
    expect((await pair({ ...body, signature: "a".repeat(86) })).status).toBe(
      400,
    );
    const responses = await Promise.all([pair(body), pair(body)]);
    expect(responses.map((r) => r.status).sort()).toEqual([200, 403]);
    const { deviceId, wsPath } = (await responses
      .find((r) => r.ok)!
      .json()) as { deviceId: string; wsPath: string };
    const signed = () => ({
      Upgrade: "websocket",
      ...headers({ deviceId, privateKey }),
    });
    const first = signed();
    const connect = (h: Record<string, string> = signed()) =>
      send(wsPath, { headers: h });
    expect(
      (await connect({ ...first, "X-Device-Nonce": crypto.randomUUID() }))
        .status,
    ).toBe(401);
    const open = async (h = signed()) => {
      const res = await connect(h);
      expect(res.status).toBe(101);
      const ws = res.webSocket!;
      const receive = () =>
        new Promise<any>((resolve) =>
          ws.addEventListener(
            "message",
            (e) =>
              resolve(e.data === "pong" ? "pong" : JSON.parse(String(e.data))),
            { once: true },
          ),
        );
      const close = new Promise<number>((resolve) =>
        ws.addEventListener("close", (e) => resolve(e.code)),
      );
      const handshake = receive();
      ws.accept();
      const hello = await handshake;
      expect(hello.type).toBe("hello");
      const ready = receive();
      ws.send(
        JSON.stringify({
          ...hello,
          type: "manifest",
          body: {
            bilibili: true,
            tools: [{ name: "test", inputSchema: { type: "object" } }],
          },
        }),
      );
      expect((await ready).type).toBe("ready");
      return { ws, receive, close, hello };
    };
    const old = await open(first);
    expect((await connect(first)).status).toBe(401);
    const { ws, receive, close, hello } = await open();
    expect(await old.close).toBe(4009);
    expect(hello.generation).toBe(old.hello.generation + 1);
    const pong = receive();
    ws.send("ping");
    expect(await pong).toBe("pong");
    expect(await (await send(path, { headers: auth })).json()).toMatchObject([
      { online: true, tools: ["test"] },
    ]);
    const call = () =>
      send("/test", {
        method: "POST",
        body: JSON.stringify({
          jsonrpc: "2.0",
          method: "tools/call",
          params: { name: deviceId + "__test" },
          id: 1,
        }),
      });
    const next = receive(),
      reply = call(),
      invoke = await next;
    expect(invoke.type).toBe("invoke");
    ws.send(
      JSON.stringify({
        ...invoke,
        type: "result",
        generation: old.hello.generation,
        body: { content: [] },
      }),
    );
    ws.send(
      JSON.stringify({
        ...invoke,
        type: "result",
        body: { content: [{ type: "text", text: "ok" }] },
      }),
    );
    expect(await (await reply).json()).toMatchObject({
      result: { content: [{ text: "ok" }] },
    });
    const navFrame = receive();
    const personal = send("/personal", {
      method: "POST",
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "bili_ai_conclusion",
          arguments: { aid: 1, cid: 2, up_mid: 3 },
        },
      }),
    });
    const nav = await navFrame;
    expect(nav.body).toMatchObject({
      kind: "http",
      credentialProfile: "bilibili",
      url: "https://api.bilibili.com/x/web-interface/nav",
    });
    const signedFrame = receive();
    ws.send(
      JSON.stringify({
        ...nav,
        type: "result",
        body: {
          code: 0,
          data: {
            wbi_img: {
              img_url: "https://i/" + "a".repeat(32) + ".png",
              sub_url: "https://i/" + "b".repeat(32) + ".png",
            },
          },
        },
      }),
    );
    const summary = await signedFrame;
    expect(summary.body.url).toMatch(/w_rid=[a-f0-9]{32}/);
    ws.send(
      JSON.stringify({
        ...summary,
        type: "result",
        body: { code: 0, data: { model_result: { summary: "ok" } } },
      }),
    );
    expect(await (await personal).json()).toMatchObject({
      result: { content: [{ type: "text" }] },
    });
    const pending = receive(),
      interrupted = call();
    await pending;
    const cancelled = receive();
    expect(
      (await send(path + "/" + deviceId, { method: "DELETE", headers: auth }))
        .status,
    ).toBe(204);
    expect((await cancelled).type).toBe("cancel");
    expect(await close).toBe(4003);
    expect(await (await interrupted).json()).toMatchObject({
      error: { message: "DEVICE_OFFLINE" },
    });
    expect((await connect()).status).toBe(403);
  } finally {
    await mf.dispose();
  }
}, 20000);
