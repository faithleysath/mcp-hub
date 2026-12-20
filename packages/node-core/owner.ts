import { randomBytes } from "node:crypto";
import { once } from "node:events";
import {
  chmodSync,
  existsSync,
  lstatSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { createConnection, createServer, type Socket } from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { dir, lock, mount, prepare, run, save, vault } from "./index.ts";
import { absent, address, endpoint, line, windows } from "./control.ts";

const path = (name: string) => join(dir, name);
const read = (name: string) => JSON.parse(readFileSync(path(name), "utf8"));

// The OS releases the SQLite transaction even on SIGKILL. Serialize stale
// PID/socket checks and replacement; never unlink a competing owner's lock.
async function elect() {
  const gate = new DatabaseSync(path("core.sqlite"));
  try {
    gate.exec("BEGIN EXCLUSIVE");
  } catch (error) {
    gate.close();
    if ((error as { errcode?: number }).errcode === 5) return;
    throw error;
  }
  const pidFile = path("core.lock");
  if (existsSync(pidFile)) {
    if (!lstatSync(pidFile).isFile()) throw Error("lock");
    const pid = Number(readFileSync(pidFile, "utf8"));
    if (!Number.isSafeInteger(pid) || pid <= 0) throw Error("pid");
    try {
      process.kill(pid, 0);
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    }
  }
  if (existsSync(endpoint)) {
    const st = lstatSync(endpoint);
    if (windows ? !st.isFile() : !st.isSocket()) throw Error("endpoint");
    const probe = createConnection(address());
    try {
      await once(probe, "connect");
      return;
    } catch (error) {
      if (!absent(error)) throw error;
    } finally {
      probe.destroy();
    }
    rmSync(endpoint);
  }
  rmSync(pidFile, { force: true });
  const unlock = lock();
  return () => {
    unlock();
    gate.close();
  };
}

async function main() {
  const mask = windows ? undefined : process.umask(0o177);
  prepare();
  const elected = await elect();
  if (!elected) return process.stdout.end("busy");
  const release = elected;
  let password = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) password += chunk;
  async function config() {
    const device = read("device.json");
    const mounts = existsSync(path("mounts.json"))
      ? mount.array().parse(read("mounts.json"))
      : [];
    const cookie = existsSync(path("bilibili"))
      ? await vault("get", "", password || undefined)
      : undefined;
    return { device, mounts, cookie };
  }
  let online = false,
    stopping = false,
    reloading = false;
  let abort = new AbortController();
  let task: Promise<unknown> = Promise.resolve();
  function launch({
    device,
    mounts,
    cookie,
  }: Awaited<ReturnType<typeof config>>) {
    abort = new AbortController();
    const { signal } = abort;
    task = run(device, mounts, cookie, signal, (value) => (online = value));
    const done = () => {
      if (!signal.aborted) void stop();
    };
    task.then(done, done);
  }
  let first: Awaited<ReturnType<typeof config>> | undefined = await config();
  const clients = new Set<Socket>();
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    const leave = () => {
      if (!clients.delete(socket)) return;
      if (!clients.size && !stopping) void stop().then(() => socket.end());
      else socket.end();
    };
    line(socket)
      .then(async (cmd) => {
        if (stopping) return socket.destroy();
        if (cmd === "status") {
          socket.end(online ? "online\n" : "offline\n");
        } else if (cmd === "attach") {
          clients.add(socket);
          socket.on("end", leave).on("close", leave);
          if (first) {
            clearTimeout(idle);
            launch(first);
            first = undefined;
          }
          socket.write(online ? "online\n" : "offline\n");
        } else if (cmd === "stop") {
          await stop();
          socket.end("stopped\n");
          socket.destroySoon();
        } else if (cmd === "reload" && !first && !reloading) {
          reloading = true;
          try {
            const next = await config();
            abort.abort();
            await task.catch(() => {});
            if (!stopping) {
              launch(next);
              socket.end("reloaded\n");
            } else socket.destroy();
          } finally {
            reloading = false;
          }
        } else socket.destroy();
      })
      .catch(() => socket.destroy());
  });
  async function stop() {
    if (stopping) return;
    stopping = true;
    clearTimeout(idle);
    server.close();
    if (windows) rmSync(endpoint, { force: true });
    abort.abort();
    await task.catch(() => {});
    release();
    for (const socket of clients) socket.destroy();
  }
  if (windows) save(endpoint, randomBytes(32).toString("hex"));
  server.listen(address());
  await once(server, "listening");
  if (mask !== undefined) {
    chmodSync(endpoint, 0o600);
    process.umask(mask);
  }
  const idle = setTimeout(() => void stop(), 5000);
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
    process.once(signal, () => void stop());
  process.stdout.end("ready");
}
main().catch(() => process.exit(1));
