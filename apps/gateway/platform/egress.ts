import type { Env } from "../index";
import {
  manifest,
  output,
  size,
  type Invocation,
} from "../../../shared/device";
import { ledger } from "./quota";
type Connection = {
  id: string;
  user: string;
  generation: number;
  ready: boolean;
  bilibili?: boolean;
  names?: string[];
};
type Reply = { error: string } | { data: unknown };
type Command = {
  op: "online" | "revoke" | "invoke" | "wbi";
  device: string;
  request: Invocation;
  key?: string;
};
const info = (s: WebSocket) => s.deserializeAttachment() as Connection;
const frame = (generation: number, id: string, type: string, body?: unknown) =>
  JSON.stringify({ v: 1, generation, id, type, body });
export class Channels {
  private pending = new Map<
    string,
    { socket: WebSocket; finish: (reply: Reply) => void }
  >();
  constructor(
    private ctx: DurableObjectState,
    private env?: Env,
  ) {
    const sql = ctx.storage.sql;
    sql.exec(
      "CREATE TABLE IF NOT EXISTS connections(device TEXT PRIMARY KEY,generation INTEGER,revoked INTEGER)",
    );
    sql.exec(
      "CREATE TABLE IF NOT EXISTS nonces(value TEXT PRIMARY KEY,expires INTEGER)",
    );
    sql.exec(
      "CREATE TABLE IF NOT EXISTS wbi(device TEXT PRIMARY KEY,key TEXT,expires INTEGER)",
    );
    if (ctx.setWebSocketAutoResponse)
      ctx.setWebSocketAutoResponse(
        new WebSocketRequestResponsePair("ping", "pong"),
      );
  }
  private active(s: WebSocket) {
    const c = info(s);
    return (
      s.readyState === 1 &&
      !!this.ctx.storage.sql
        .exec(
          "SELECT 1 FROM connections WHERE device=? AND generation=? AND revoked=0",
          c.id,
          c.generation,
        )
        .toArray().length
    );
  }
  upgrade(r: Request) {
    const id = r.headers.get("id")!,
      user = r.headers.get("user")!,
      nonce = r.headers.get("nonce")!,
      time = Number(r.headers.get("time"));
    const sql = this.ctx.storage.sql,
      now = Date.now();
    sql.exec("DELETE FROM nonces WHERE expires<?", now);
    if (
      Math.abs(now - time) > 60000 ||
      !sql
        .exec(
          "INSERT OR IGNORE INTO nonces VALUES(?,?) RETURNING value",
          id + nonce,
          time + 60000,
        )
        .toArray().length
    )
      return new Response(null, { status: 401 });
    const row = sql
      .exec<{ generation: number }>(
        "INSERT INTO connections VALUES(?,1,0) ON CONFLICT(device) DO UPDATE SET generation=generation+1 WHERE revoked=0 RETURNING generation",
        id,
      )
      .toArray()[0];
    if (!row) return new Response(null, { status: 403 });
    this.disconnect(id, 4009);
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server, [id]);
    server.serializeAttachment({
      id,
      user,
      generation: row.generation,
      ready: false,
    });
    server.send(frame(row.generation, id, "hello"));
    return new Response(null, {
      status: 101,
      webSocket: client,
      headers: { "Cache-Control": "private, no-store" },
    });
  }
  close(s: WebSocket, code = 1000) {
    for (const [id, p] of this.pending)
      if (p.socket === s) {
        if (s.readyState === 1) s.send(frame(info(s).generation, id, "cancel"));
        p.finish({ error: "DEVICE_OFFLINE" });
      }
    if (s.readyState < 2) s.close(code);
  }
  private disconnect(id: string, code: number) {
    for (const s of this.ctx.getWebSockets(id)) this.close(s, code);
  }
  async message(s: WebSocket, data: string | ArrayBuffer) {
    if (!this.active(s)) return;
    const c = info(s);
    if (typeof data !== "string" || size(data) > 1100000)
      return this.close(s, 1009);
    let f;
    try {
      f = JSON.parse(data);
    } catch {
      return this.close(s, 1008);
    }
    if (f?.v !== 1 || f.generation !== c.generation) return;
    if (f.type === "result") {
      const p = this.pending.get(f.id);
      if (p?.socket === s)
        p.finish(f.error ? { error: "DEVICE_ERROR" } : { data: f.body });
      return;
    }
    if (f.type !== "manifest" || f.id !== c.id || size(data) > 65536)
      return this.close(s, 1008);
    const parsed = manifest.safeParse(f.body);
    if (!parsed.success) return this.close(s, 1008);
    const m = parsed.data;
    await this.ctx.blockConcurrencyWhile(async () => {
      const row = await this.env!.DB.prepare(
        "UPDATE devices SET manifest_json=?,capabilities_json=?,last_seen_at=? WHERE id=? AND user_id=? AND revoked_at IS NULL RETURNING id",
      )
        .bind(
          JSON.stringify(m),
          JSON.stringify({ bilibili: m.bilibili }),
          Date.now(),
          c.id,
          c.user,
        )
        .first();
      if (!row) return this.close(s, 4003);
      s.serializeAttachment({
        ...c,
        ready: true,
        names: m.tools.map((t) => t.name),
        bilibili: m.bilibili,
      });
      s.send(frame(c.generation, c.id, "ready"));
    });
  }
  async command({ op, device, request, key }: Command) {
    const sql = this.ctx.storage.sql;
    if (op === "online")
      return Response.json(
        this.ctx
          .getWebSockets()
          .filter((s) => this.active(s) && info(s).ready)
          .map((s) => info(s).id),
      );
    if (op === "revoke") {
      sql.exec("INSERT OR REPLACE INTO connections VALUES(?,0,1)", device);
      sql.exec("DELETE FROM wbi WHERE device=?", device);
      this.disconnect(device, 4003);
      return Response.json(true);
    }
    if (op === "wbi") {
      if (key)
        sql.exec(
          "INSERT OR REPLACE INTO wbi VALUES(?,?,?)",
          device,
          key,
          Date.now() + 1800000,
        );
      return Response.json(
        sql
          .exec(
            "SELECT key FROM wbi WHERE device=? AND expires>?",
            device,
            Date.now(),
          )
          .toArray()[0]?.key ?? null,
      );
    }
    const s = this.ctx
      .getWebSockets(device)
      .find((s) => this.active(s) && info(s).ready);
    if (!s) return Response.json({ error: "DEVICE_OFFLINE" });
    const c = info(s);
    if (request.kind === "mcp" ? !c.names?.includes(request.name) : !c.bilibili)
      return Response.json({ error: "NOT_PUBLISHED" });
    const id = crypto.randomUUID();
    let resolve!: (value: Reply) => void;
    const promise = new Promise<Reply>((done) => (resolve = done));
    this.pending.set(id, { socket: s, finish: resolve });
    const timer = setTimeout(() => {
      resolve({ error: "DEVICE_TIMEOUT" });
      if (s.readyState === 1) s.send(frame(c.generation, id, "cancel"));
    }, 12000);
    try {
      s.send(frame(c.generation, id, "invoke", request));
      return Response.json(await promise);
    } finally {
      clearTimeout(timer);
      this.pending.delete(id);
    }
  }
}
export async function invoke(
  env: Env,
  user: string,
  device: string,
  request: Invocation,
) {
  const reply = await ledger<Reply>(env, user, {
    op: "invoke",
    device,
    request,
  });
  if ("error" in reply) throw Error(reply.error);
  const bytes = size(JSON.stringify(reply.data ?? null));
  if (request.kind === "mcp") {
    if (bytes > 524288) throw Error("LIMIT");
    return output.parse(reply.data);
  }
  if (bytes > 1100000) throw Error("LIMIT");
  return reply.data;
}
export function egressFetch(env: Env, user: string, device: string) {
  return {
    key: (key?: string) =>
      ledger<string | null>(env, user, { op: "wbi", device, key }),
    get: (url: URL) =>
      invoke(env, user, device, {
        kind: "http",
        method: "GET",
        url: url.href,
        ...(url.hostname === "api.bilibili.com"
          ? { credentialProfile: "bilibili" as const }
          : {}),
      }),
  };
}
