import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createConnection, type Socket } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { backend, dir, prepare } from "./vault.ts";

export const windows = process.platform === "win32";
export const endpoint = join(dir, windows ? "core.pipe" : "core.sock");
export function address() {
  if (!windows) return endpoint;
  const nonce = readFileSync(endpoint, "utf8");
  if (!/^[a-f0-9]{64}$/.test(nonce)) throw Error("pipe");
  return "\\\\.\\pipe\\mcp-hub-core-" + nonce;
}
export const absent = (error: unknown) =>
  ["ECONNREFUSED", "ENOENT"].includes(
    (error as NodeJS.ErrnoException).code ?? "",
  );

type Command = "status" | "reload" | "stop";
type Reply = "online" | "offline" | "reloaded" | "stopped";

// One bounded line per direction; an open attach connection is one lease.
export function line(socket: Socket) {
  return new Promise<string>((resolve, reject) => {
    let data = "";
    socket.setTimeout(5000, () => socket.destroy());
    socket.once("error", reject);
    socket.once("close", () => reject(Error("closed")));
    socket.on("data", (chunk: Buffer) => {
      if (data.length + chunk.length > 64) return socket.destroy();
      data += chunk.toString("latin1");
      if (data.slice(0, -1).includes("\n")) return socket.destroy();
      if (data.endsWith("\n")) {
        socket.setTimeout(0);
        resolve(data.slice(0, -1));
      }
    });
  });
}
async function request(command: Command | "attach") {
  const socket = createConnection(address());
  const closed = new Promise<void>((resolve) =>
    socket.once("close", () => resolve()),
  );
  socket.once("connect", () => socket.write(command + "\n"));
  const reply = await line(socket);
  if (!["online", "offline", "reloaded", "stopped"].includes(reply)) {
    socket.destroy();
    throw Error("control");
  }
  return { socket, closed, reply: reply as Reply };
}
export async function control(command: Command) {
  prepare();
  try {
    const { socket, reply, closed } = await request(command);
    socket.end();
    await closed;
    return reply;
  } catch (error) {
    if (command === "status" && absent(error)) return "not running";
    throw error;
  }
}
async function start(password?: () => Promise<string | undefined>) {
  const pass =
    existsSync(join(dir, "bilibili")) && backend() === "file"
      ? await password?.()
      : undefined;
  const child = spawn(
    process.execPath,
    [join(import.meta.dirname, "owner.ts")],
    {
      detached: true,
      windowsHide: true,
      stdio: ["pipe", "pipe", "ignore"],
    },
  );
  const result = new Promise<string>((resolve, reject) => {
    child.stdout.once("error", reject);
    child.once("error", reject);
    child.stdout.once("data", (chunk) => resolve(chunk.toString()));
    child.stdout.once("end", () => reject(Error("startup")));
  });
  child.stdin.on("error", () => {});
  child.stdin.end(pass);
  child.unref();
  return result.finally(() => child.stdout.destroy());
}
export async function attachOrStart(
  password?: () => Promise<string | undefined>,
) {
  prepare();
  let cached: Promise<string | undefined> | undefined;
  const getPassword = async () => (cached ??= password?.());
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      const { socket, closed } = await request("attach");
      return {
        closed,
        status: () => control("status"),
        reload: () => control("reload"),
        stop: () => control("stop"),
        detach() {
          if (!socket.writableEnded) socket.end();
          return closed;
        },
      };
    } catch (error) {
      if (absent(error)) {
        if ((await start(getPassword)) === "ready") continue;
      } else {
        const { code, message } = error as NodeJS.ErrnoException;
        if (message !== "closed" && code !== "ECONNRESET" && code !== "EPIPE")
          throw error;
      }
      await delay(30);
    }
  }
  throw Error("busy");
}
