import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import {
  existsSync,
  mkdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createConnection } from "node:net";
import { join } from "node:path";
import { WebSocketServer } from "ws";
import { endpoint } from "../packages/node-core/control.ts";
import extension from "../packages/pi-extension/index.js";
import { apply } from "../packages/dsh-plugin/index.js";
import {
  attachOrStart,
  control,
  dir,
  seal,
  registration,
} from "../packages/node-core/index.ts";

const root = await vi.hoisted(async () => {
  const { mkdtempSync } = await import("node:fs");
  return mkdtempSync((process.env.TMPDIR || "/tmp") + "/hub-");
});
vi.mock("node:os", async (original) => ({
  ...(await original<typeof import("node:os")>()),
  homedir: () => root,
}));
if (dir !== join(root, ".mcp-hub")) throw Error("isolated home required");
const lock = join(dir, "core.lock");
const { privateKey } = registration("test");
let gateway: WebSocketServer,
  connections = 0,
  conflicts = 0;
beforeEach(async () => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "device.json"),
    JSON.stringify({ privateKey, deviceId: "test" }),
  );
  gateway = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(gateway, "listening");
  const { port } = gateway.address() as { port: number };
  connections = conflicts = 0;
  gateway.on("connection", (socket) => {
    connections++;
    if (gateway.clients.size > 1) {
      conflicts++;
      return socket.close(4009);
    }
    const send = (type: string) =>
      socket.send(JSON.stringify({ v: 1, type, id: "test", generation: 1 }));
    send("hello");
    socket.once("message", () => send("ready"));
  });
  // Redirect only the device WebSocket in real child processes to the local gateway.
  const preload = join(root, "redirect.mjs");
  writeFileSync(
    preload,
    `
    import {registerHooks} from "node:module";
    registerHooks({resolve(name,ctx,next) {
      if(name==="ws" && ctx.parentURL.endsWith("/node-core/index.ts"))
        return {shortCircuit:true,url:new URL("./socket.mjs",import.meta.url).href};
      return next(name,ctx);
    }});
  `,
  );
  writeFileSync(
    join(root, "socket.mjs"),
    `
    import WS from ${JSON.stringify(import.meta.resolve("ws"))};
    export default class extends WS {
      terminate() {
        if (process.env.TEST_SLOW_CLOSE) setTimeout(() => super.terminate(), 500);
        else super.terminate();
      }
      constructor(url,options) {
        if (url !== "wss://mcp.isok.dev/api/devices/ws") throw Error();
        super("ws://127.0.0.1:${port}", options);
      }
    }
  `,
  );
  vi.stubEnv("HOME", root);
  vi.stubEnv("USERPROFILE", root);
  vi.stubEnv("NODE_OPTIONS", "--import=" + preload);
});
afterEach(async () => {
  await control("stop").catch(() => {});
  for (const client of gateway.clients) client.terminate();
  gateway.close();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});
function hosts() {
  const hooks: Record<string, () => Promise<void>> = {};
  const ctx = {
    on(key: string, fn: () => Promise<void>) {
      hooks[key] = fn;
    },
    registerCommand() {},
  };
  extension(ctx);
  return { hooks, start: () => apply(ctx) };
}
const online = () =>
  expect.poll(() => control("status"), { timeout: 4000 }).toBe("online");
function clean() {
  expect(existsSync(lock)).toBe(false);
  expect(existsSync(endpoint)).toBe(false);
  expect(conflicts).toBe(0);
}
it("restarts when reload cancels a pending mount publication", async () => {
  const mount = createServer();
  mount.listen(0, "127.0.0.1");
  await once(mount, "listening");
  try {
    const { port } = mount.address() as { port: number };
    const config = join(dir, "mounts.json");
    writeFileSync(
      config,
      JSON.stringify([
        { id: "local", tools: ["read"], target: "http://127.0.0.1:" + port },
      ]),
    );
    const publishing = once(mount, "request");
    const core = await attachOrStart();
    await publishing;
    expect(connections).toBe(0);
    writeFileSync(config, "[]");
    expect(await core.reload()).toBe("reloaded");
    await online();
    expect(connections).toBe(1);
    await core.detach();
    clean();
  } finally {
    mount.closeAllConnections();
    mount.close();
  }
});

it("probes a listening owner without starting or releasing a lease", async () => {
  const owner = spawn(process.execPath, ["packages/node-core/owner.ts"], {
    stdio: ["ignore", "pipe", "ignore"],
  });
  const exit = once(owner, "exit");
  try {
    await once(owner.stdout, "data");
    expect(await control("status")).toBe("offline");
    expect(await control("status")).toBe("offline");
    expect(connections).toBe(0);
    const core = await attachOrStart();
    await online();
    expect(owner.exitCode).toBeNull();
    await core.detach();
    await exit;
    clean();
  } finally {
    owner.kill();
  }
});

it("hands off the last lease while the previous WSS is still closing", async () => {
  vi.stubEnv("TEST_SLOW_CLOSE", "1");
  const first = await attachOrStart();
  await online();
  const leaving = first.detach();
  await expect.poll(() => existsSync(endpoint), { interval: 5 }).toBe(false);
  expect(existsSync(lock)).toBe(true);
  vi.stubEnv("TEST_SLOW_CLOSE", "");
  const next = await attachOrStart();
  await leaving;
  await online();
  expect(connections).toBe(2);
  await next.detach();
  clean();
});

it("shares the CLI owner across concurrent Pi and dsh starts, reload and disposal", async () => {
  const { hooks, start } = hosts();
  const cli = spawn(process.execPath, ["packages/cli/index.ts", "run"], {
    stdio: ["ignore", "pipe", "ignore"],
  });
  const exit = once(cli, "exit");
  try {
    await Promise.all([
      once(cli.stdout, "data"),
      hooks.session_start(),
      start(),
    ]);
    await online();
    await hooks.session_shutdown();
    await hooks.session_start();
    await Promise.all([
      hooks.dispose(),
      hooks.dispose(),
      hooks.session_shutdown(),
    ]);
    await online();
    expect(connections).toBe(1);
    expect(cli.exitCode).toBeNull();
    cli.kill("SIGINT");
    await exit;
    clean();
  } finally {
    cli.kill();
  }
});
it("keeps the second host alive after the starter leaves and releases the last lease", async () => {
  const { hooks, start } = hosts();
  expect(await control("status")).toBe("not running");
  await hooks.session_start();
  await start();
  await hooks.session_shutdown();
  await online();
  expect(connections).toBe(1);
  await hooks.dispose();
  clean();
});
it.skipIf(process.platform === "win32")(
  "recovers a dead PID and real stale socket; bounds IPC and returns only fixed replies",
  async () => {
    const dead = spawnSync(process.execPath, [
      "-e",
      `require("net").createServer().listen(${JSON.stringify(endpoint)},()=>process.kill(process.pid,"SIGKILL"))`,
    ]);
    expect(statSync(endpoint).isSocket()).toBe(true);
    writeFileSync(lock, String(dead.pid));
    const cookie = "SESSDATA=fixture";
    const password = "local fixture pass";
    writeFileSync(join(dir, "credentials.enc"), seal(cookie, password));
    writeFileSync(join(dir, "bilibili"), "1");
    const core = await attachOrStart(async () => password);
    await online();
    expect(statSync(endpoint).mode & 0o777).toBe(0o600);
    async function raw(data: string) {
      const socket = createConnection(endpoint);
      let response = "";
      socket.on("data", (chunk) => (response += chunk));
      socket.end(data);
      await once(socket, "close");
      expect(response).not.toContain(privateKey);
      expect(response).not.toContain(cookie);
      expect(response).not.toMatch(/Cookie|SESSDATA|PRIVATE KEY/i);
      return response;
    }
    expect(await raw("status\n")).toBe("online\n");
    expect(await raw("read device.json\n")).toBe("");
    expect(await raw("x".repeat(4097) + "\n")).toBe("");
    expect(await core.reload()).toBe("reloaded");
    await online();
    expect(connections).toBe(2);
    expect(await core.stop()).toBe("stopped");
    await core.closed;
    clean();
  },
);
