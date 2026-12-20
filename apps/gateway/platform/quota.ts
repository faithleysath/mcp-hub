import { Channels } from "./egress";
import { account } from "../../../shared/policies";
import type { Env } from "../index";

export class UserDO {
  private storage: DurableObjectStorage;
  private channels: Channels;
  webSocketMessage(s: WebSocket, data: string | ArrayBuffer) {
    return this.channels.message(s, data);
  }
  webSocketClose(s: WebSocket) {
    this.channels.close(s);
  }
  webSocketError(s: WebSocket) {
    this.channels.close(s, 1011);
  }
  constructor(state: DurableObjectState, env?: Env) {
    this.channels = new Channels(state, env);
    this.storage = state.storage;
    state.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS quota (period INTEGER PRIMARY KEY, window INTEGER, used INTEGER)",
    );
    state.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS exchanges (id TEXT PRIMARY KEY, fingerprint TEXT, expires INTEGER)",
    );
  }
  async fetch(r: Request) {
    if (new URL(r.url).pathname === "/ws") return this.channels.upgrade(r);
    const body = await r.json<any>();
    if (body.op) return this.channels.command(body);
    const { charge, id, previous, next } = body as {
      charge?: boolean;
      id?: string;
      previous?: string;
      next?: string;
    };
    const sql = this.storage.sql,
      now = Date.now();
    return this.storage.transactionSync(() => {
      // KV can still serve the previous code or refresh token at another edge.
      if (id) {
        const current = sql
          .exec<{ fingerprint: string }>(
            "SELECT fingerprint FROM exchanges WHERE id=? AND expires>?",
            id,
            now,
          )
          .toArray()[0]?.fingerprint;
        if (current !== previous) return Response.json(false);
        if (next) {
          sql.exec("DELETE FROM exchanges WHERE expires<=?", now);
          sql.exec(
            "INSERT OR REPLACE INTO exchanges VALUES(?,?,?)",
            id,
            next,
            now + 31 * 86400000,
          );
        }
        return Response.json(true);
      }
      const windows = ([60, 10] as const).map((period) => {
        const window = Math.floor(now / (period * 1000));
        const used =
          sql
            .exec<{ used: number }>(
              "SELECT used FROM quota WHERE period=? AND window=?",
              period,
              window,
            )
            .toArray()[0]?.used ?? 0;
        return {
          period,
          window,
          used,
          left: (period === 60 ? account.minute : account.burst) - used,
        };
      });
      const allowed = windows.every((x) => x.left > 0);
      const debit = charge && allowed ? 1 : 0;
      if (debit)
        for (const x of windows)
          sql.exec(
            "INSERT OR REPLACE INTO quota VALUES(?,?,?)",
            x.period,
            x.window,
            x.used + 1,
          );
      return Response.json({
        allowed,
        minute: windows[0].left - debit,
        burst: windows[1].left - debit,
      });
    });
  }
}
export async function ledger<T>(env: Env, user: string, body: object) {
  const stub = env.USERS.get(env.USERS.idFromName(user));
  const res = await stub.fetch("https://user/", {
    method: "POST",
    body: JSON.stringify(body),
  });
  if (!res.ok) throw Error("account unavailable");
  return res.json<T>();
}
export const balance = (env: Env, user: string, charge = false) =>
  ledger<{ allowed: boolean; minute: number; burst: number }>(env, user, {
    charge,
  });
