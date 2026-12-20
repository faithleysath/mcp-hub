import { spawn } from "node:child_process";
import { request } from "node:http";
import { z } from "zod";
import {
  manifest,
  label,
  output,
  size,
  type Manifest,
} from "../../shared/device.ts";
import { bounded } from "./egress.ts";

export function loopback(value: string) {
  const u = new URL(value);
  if (
    u.protocol !== "http:" ||
    !["127.0.0.1", "[::1]", "localhost"].includes(u.hostname) ||
    u.username ||
    u.password ||
    u.hash
  )
    throw Error("local only");
  if (u.hostname === "localhost") u.hostname = "127.0.0.1";
  return u;
}
export const mount = z.object({
  id: z.string().regex(/^[a-zA-Z0-9-]{1,20}$/),
  tools: z.array(label).min(1),
  target: z.union([
    z.string().refine((s) => {
      try {
        loopback(s);
        return true;
      } catch {
        return false;
      }
    }),
    z.array(z.string()).min(1),
  ]),
});
export type Mount = z.infer<typeof mount>;
const max = 524288;
function stdio([command, ...args]: string[]) {
  const child = spawn(command, args, {
    stdio: ["pipe", "pipe", "ignore"],
    env: { PATH: process.env.PATH, HOME: process.env.HOME },
  });
  let pending:
      | {
          id: number;
          resolve: (value: unknown) => void;
          reject: (err: Error) => void;
        }
      | undefined,
    buffer = Buffer.alloc(0);
  const fail = () => {
    pending?.reject(Error("transport"));
    child.kill("SIGKILL");
  };
  child.on("error", fail).on("exit", () => pending?.reject(Error("closed")));
  child.stdin.on("error", fail);
  child.stdout.on("data", (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (true) {
      const end = buffer.indexOf(10);
      if (end > max || (end < 0 && buffer.length > max)) return fail();
      if (end < 0) return;
      try {
        const msg = JSON.parse(buffer.subarray(0, end).toString());
        if (pending && msg.id === pending.id) pending.resolve(msg);
      } catch {
        return fail();
      }
      buffer = buffer.subarray(end + 1);
    }
  });
  return {
    send: (json: string, id?: number) =>
      new Promise<unknown>((resolve, reject) => {
        if (child.exitCode !== null || child.killed)
          return reject(Error("closed"));
        if (id !== undefined) pending = { id, resolve, reject };
        child.stdin.write(json + "\n", () => {
          if (id === undefined) resolve(null);
        });
      }),
    close: () => {
      child.stdin.end();
      setTimeout(() => {
        if (child.exitCode === null) child.kill("SIGKILL");
      }, 200).unref();
    },
  };
}
function http(url: URL, signal: AbortSignal) {
  let session = "",
    protocol = "2025-11-25";
  return {
    send: (json: string, id?: number) =>
      new Promise<unknown>((resolve, reject) => {
        const req = request(
          url.href,
          {
            method: "POST",
            agent: false,
            signal: id === undefined ? AbortSignal.timeout(500) : signal,
            headers: {
              "Content-Type": "application/json",
              Accept: "application/json, text/event-stream",
              "MCP-Protocol-Version": protocol,
              ...(session ? { "Mcp-Session-Id": session } : {}),
            },
          },
          (res) => {
            if (![200, 202, 204].includes(res.statusCode ?? 0)) {
              res.destroy();
              reject(Error("status"));
              return;
            }
            if (id === undefined) {
              res.destroy();
              resolve(null);
              return;
            }
            if (typeof res.headers["mcp-session-id"] === "string")
              session = res.headers["mcp-session-id"];
            (async () => {
              if (!res.headers["content-type"]?.startsWith("text/event-stream"))
                return JSON.parse((await bounded(res, max)).toString());
              let data = Buffer.alloc(0);
              for await (const chunk of res) {
                data = Buffer.concat([data, chunk]);
                if (data.length > max) throw Error("limit");
                const events: string[] = data.toString().split(/\r?\n\r?\n/);
                for (const event of events.slice(0, -1)) {
                  const value = event
                    .split(/\r?\n/)
                    .filter((l) => l.startsWith("data:"))
                    .map((l) => l.slice(5))
                    .join("\n");
                  if (value && JSON.parse(value).id === id)
                    return JSON.parse(value);
                }
              }
              throw Error("closed");
            })().then(resolve, reject);
          },
        );
        req.on("error", reject).end(json);
      }),
    negotiated: (value: string) => {
      protocol = value;
    },
    close: () => {},
  };
}
export async function bridge(
  m: Mount,
  signal: AbortSignal,
  call?: { name: string; args: Record<string, unknown> },
) {
  if (call && !m.tools.includes(call.name)) throw Error("not published");
  const stop = AbortSignal.any([signal, AbortSignal.timeout(10000)]);
  stop.throwIfAborted();
  const transport: {
    send: (json: string, id?: number) => Promise<unknown>;
    negotiated?: (value: string) => void;
    close: () => void;
  } =
    typeof m.target === "string"
      ? http(loopback(m.target), stop)
      : stdio(m.target);
  let seq = 0;
  const notify = (method: string, params: object) =>
    transport.send(JSON.stringify({ jsonrpc: "2.0", method, params }));
  let rejectAbort!: (err: Error) => void;
  const aborted = new Promise<never>((_, reject) => (rejectAbort = reject));
  const cancel = () => {
    void notify("notifications/cancelled", { requestId: seq }).catch(() => {});
    rejectAbort(Error("cancelled"));
  };
  stop.addEventListener("abort", cancel, { once: true });
  const rpc = async (method: string, params: object) => {
    const id = ++seq;
    const msg = await transport.send(
      JSON.stringify({ jsonrpc: "2.0", method, id, params }),
      id,
    );
    return z
      .object({
        id: z.literal(id),
        jsonrpc: z.literal("2.0"),
        result: z.record(z.string(), z.unknown()),
      })
      .parse(msg).result;
  };
  try {
    return await Promise.race([
      aborted,
      (async () => {
        const init = await rpc("initialize", {
          protocolVersion: "2025-11-25",
          capabilities: {},
          clientInfo: { name: "mcp-hub-node", version: "1" },
        });
        if (typeof init.protocolVersion !== "string") throw Error("protocol");
        transport.negotiated?.(init.protocolVersion);
        await notify("notifications/initialized", {});
        if (call) {
          const result = output.parse(
            await rpc("tools/call", { name: call.name, arguments: call.args }),
          );
          if (size(JSON.stringify(result)) > max) throw Error("limit");
          return result;
        }
        const tools: unknown[] = [];
        let cursor;
        do {
          const page = await rpc("tools/list", { cursor });
          tools.push(
            ...z
              .array(z.object({ name: z.string() }).passthrough())
              .parse(page.tools)
              .filter((t) => m.tools.includes(t.name))
              .map((t) => ({ ...t, name: m.id + "__" + t.name })),
          );
          cursor = page.nextCursor;
        } while (cursor && seq < 20);
        return manifest.parse({ bilibili: false, tools }).tools;
      })(),
    ]);
  } finally {
    stop.removeEventListener("abort", cancel);
    transport.close();
  }
}
export async function publish(
  mounts: Mount[],
  bilibili: boolean,
  signal = new AbortController().signal,
): Promise<Manifest> {
  const tools = [];
  for (const m of mounts) {
    const rows = await bridge(m, signal);
    if (!Array.isArray(rows)) throw Error("invalid");
    tools.push(...rows);
  }
  return manifest.parse({ tools, bilibili });
}
