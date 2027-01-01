import type { DatabaseSync } from "node:sqlite";
import { createCipheriv } from "node:crypto";
import type { TransportResponse } from "../../servers/tomato-novel/protocol/transport";
export function makeDoSql(db: DatabaseSync) {
  return {
    exec(query: string, ...params: unknown[]) {
      const clean = query.trim().toUpperCase();
      const rows =
        clean.startsWith("SELECT") || clean.startsWith("PRAGMA")
          ? db.prepare(query).all(...(params as any[]))
          : (db.prepare(query).run(...(params as any[])), []);
      return { toArray: () => rows };
    },
  };
}

export function trRes(
  status: number,
  bodyText: string,
  headers: Record<string, string> = {},
): TransportResponse {
  const bytes = new TextEncoder().encode(bodyText);
  const h = new Headers(headers);
  return {
    status,
    headers: h,
    setCookies: h.getSetCookie(),
    body: bytes,
    json() {
      return JSON.parse(bodyText);
    },
    text() {
      return bodyText;
    },
  };
}

export const KEY_B64 = (() => {
  const master = Buffer.from("ac25c67ddd8f38c1b37a2348828e222e", "hex");
  const iv = Buffer.alloc(16, 5);
  const c = createCipheriv("aes-128-cbc", master, iv);
  return Buffer.concat([
    iv,
    c.update(Buffer.from("0123456789abcdef")),
    c.final(),
  ]).toString("base64");
})();

export function scanDoTables(doDb: DatabaseSync): string {
  const tables = doDb
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
    )
    .all() as { name: string }[];
  return tables
    .map((t) => JSON.stringify(doDb.prepare(`SELECT * FROM ${t.name}`).all()))
    .join("\n");
}
