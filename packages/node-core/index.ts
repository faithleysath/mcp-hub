import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import WebSocket from "ws";
import { invocation, proof, pairProof, size } from "../../shared/device.ts";
import { bridge, publish, type Mount } from "./bridge.ts";
import { egress } from "./egress.ts";
export * from "./bridge.ts";
export * from "./vault.ts";
export { attachOrStart, control } from "./control.ts";
const origin = "https://mcp.isok.dev";
type Device = { deviceId: string; privateKey: string };
const signature = (message: string, key: string) =>
  sign(null, Buffer.from(message), key).toString("base64url");
export function registration(code: string) {
  const keys = generateKeyPairSync("ed25519");
  const privateKey = keys.privateKey
    .export({ type: "pkcs8", format: "pem" })
    .toString();
  const publicKey = keys.publicKey.export({ format: "jwk" }).x!;
  return {
    privateKey,
    body: {
      code,
      publicKey,
      signature: signature(pairProof(code, publicKey), privateKey),
    },
  };
}
export async function pair(code: string): Promise<Device> {
  const { privateKey, body } = registration(code);
  const res = await fetch(origin + "/api/devices/pair", {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(10000),
    body: JSON.stringify(body),
  });
  if (!res.ok) throw Error("pair");
  const { deviceId } = await res.json<{ deviceId: string }>();
  if (!deviceId) throw Error("pair");
  return { deviceId, privateKey };
}
export function headers({ deviceId, privateKey }: Device) {
  const time = String(Date.now()),
    nonce = randomUUID();
  return {
    "X-Device-Id": deviceId,
    "X-Device-Time": time,
    "X-Device-Nonce": nonce,
    "X-Device-Signature": signature(proof(deviceId, time, nonce), privateKey),
  };
}
export const retry = (code: number) => code !== 4009 && code !== 4003;
export async function run(
  device: Device,
  mounts: Mount[],
  cookie?: string,
  signal?: AbortSignal,
  online?: (value: boolean) => void,
) {
  const published = await publish(mounts, !!cookie, signal);
  if (size(JSON.stringify(published)) > 65000) throw Error("manifest");
  let backoff = 1000;
  while (!signal?.aborted) {
    const socket = new WebSocket("wss://mcp.isok.dev/api/devices/ws", {
      headers: headers(device),
      maxPayload: 131072,
      handshakeTimeout: 10000,
      perMessageDeflate: false,
    });
    const abort = () => socket.terminate();
    signal?.addEventListener("abort", abort);
    let generation = 0,
      ready = false;
    let heartbeat: ReturnType<typeof setTimeout>;
    const schedule = () => {
      clearTimeout(heartbeat);
      heartbeat = setTimeout(() => {
        if (socket.readyState !== WebSocket.OPEN) return;
        socket.send("ping");
        heartbeat = setTimeout(() => socket.terminate(), 15000);
      }, 30000);
    };
    socket.once("open", schedule);
    const active = new Map<string, AbortController>();
    const send = (
      type: string,
      id: string,
      body?: unknown,
      error?: boolean,
    ) => {
      if (socket.readyState !== WebSocket.OPEN) return;
      const data = JSON.stringify({ v: 1, type, generation, id, body, error });
      socket.send(
        size(data) > 1100000
          ? JSON.stringify({ v: 1, type, generation, id, error: true })
          : data,
      );
    };
    socket.on("message", async (raw) => {
      if (raw.toString() === "pong") {
        schedule();
        return;
      }
      let f;
      try {
        f = JSON.parse(raw.toString());
      } catch {
        return socket.close(1008);
      }
      if (
        f?.v !== 1 ||
        typeof f.id !== "string" ||
        !Number.isSafeInteger(f.generation)
      )
        return;
      if (!generation && f.type === "hello" && f.id === device.deviceId) {
        generation = f.generation;
        send("manifest", f.id, published);
        return;
      }
      if (f.generation !== generation || !generation) return;
      if (f.type === "ready" && f.id === device.deviceId) {
        ready = true;
        online?.(true);
        backoff = 1000;
        return;
      }
      if (f.type === "cancel") {
        active.get(f.id)?.abort();
        return;
      }
      if (!ready || f.type !== "invoke" || active.has(f.id)) return;
      if (active.size >= 4) return send("result", f.id, undefined, true);
      const control = new AbortController();
      active.set(f.id, control);
      try {
        const job = invocation.parse(f.body);
        let data;
        if (job.kind === "http")
          data = await egress(job, cookie, control.signal);
        else {
          const mount = mounts.find((m) => job.name.startsWith(m.id + "__"));
          if (!mount || !published.tools.some((t) => t.name === job.name))
            throw Error("tool");
          data = await bridge(mount, control.signal, {
            name: job.name.slice(mount.id.length + 2),
            args: job.args,
          });
        }
        if (!control.signal.aborted) send("result", f.id, data);
      } catch {
        if (!control.signal.aborted) send("result", f.id, undefined, true);
      } finally {
        active.delete(f.id);
      }
    });
    const code = await new Promise<number>((resolve) => {
      socket.on("unexpected-response", (_req, res) => {
        res.destroy();
        resolve(res.statusCode === 403 ? 4003 : 1006);
      });
      socket.on("error", () => socket.terminate());
      socket.once("close", resolve);
    });
    signal?.removeEventListener("abort", abort);
    online?.(false);
    clearTimeout(heartbeat!);
    for (const c of active.values()) c.abort();
    if (signal?.aborted || !retry(code)) return code;
    await delay(backoff + Math.random() * 500, undefined, { signal }).catch(
      () => {},
    );
    backoff = Math.min(60000, backoff * 2);
  }
}
