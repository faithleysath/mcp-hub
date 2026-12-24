import { sha256Hex as digest } from "../../shared/crypto";

export function randomId(length: number) {
  const alphabet =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  return Array.from(
    crypto.getRandomValues(new Uint8Array(length)),
    (v) => alphabet[v & 63],
  ).join("");
}

export async function authenticate(
  headers: Headers,
  db: D1Database,
  ctx: ExecutionContext,
  role: "debug" | "mcp" = "mcp",
) {
  const auth = headers.get("Authorization"),
    api = headers.get("X-API-Key");
  if (auth === null && api === null) return null;
  const raw = auth === null ? api : /^Bearer (\S+)$/i.exec(auth)?.[1];
  if (
    !raw ||
    !raw.startsWith(role === "debug" ? "mcp_dbg_" : "mcp_live_") ||
    !/^mcp_(?:live|dbg)_[\w-]{8}_[\w-]{32}$/.test(raw) ||
    (api !== null && api !== raw)
  )
    return false;
  const row = await db
    .prepare(
      `SELECT id,label,role,last_used_at FROM api_keys WHERE key_hash=? AND revoked_at IS NULL`,
    )
    .bind(await digest(raw))
    .first<{
      id: string;
      label: string;
      role: "mcp" | "debug";
      last_used_at: number | null;
    }>();
  if (!row || row.role !== role) return false;
  const now = Date.now(),
    cutoff = now - 300000;
  if (row.last_used_at === null || row.last_used_at < cutoff)
    ctx.waitUntil(
      db
        .prepare(
          "UPDATE api_keys SET last_used_at=? WHERE id=? AND revoked_at IS NULL AND (last_used_at IS NULL OR last_used_at<?)",
        )
        .bind(now, row.id, cutoff)
        .run(),
    );
  return { id: row.id, label: row.label, role: row.role };
}
