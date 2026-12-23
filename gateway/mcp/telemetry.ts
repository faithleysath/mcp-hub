import { type Entry } from "../../catalog";

import { hub } from "../codemode";

import type { Env } from "../env";
import { sha256Hex as digest } from "../../shared/crypto";
async function hash(ip: string, salt: string) {
  if (!salt) return "";
  return (
    await digest([salt, new Date().toISOString().slice(0, 10), ip].join("|"))
  ).slice(0, 8);
}
export function telemetry(
  r: Request,
  env: Env,
  ctx: ExecutionContext,
  e: Entry | typeof hub,
  ip: string,
  hubSlug: string,
  start: number,
  cors: Headers,
  info: () => {
    method: string;
    tool: string;
    client: string;
    auth: string;
    id: number | string | null;
  },
) {
  return async (
    res: Response,
    limited = false,
    entry = e,
    name = info().tool,
    requestId = info().id,
    began = start,
  ) => {
    const { method, client, auth } = info();
    const bytes = await res.arrayBuffer();
    const reported = res.headers.get("X-MCP-Outcome") ?? "";
    let outcome = limited
      ? "rate_limited"
      : ["ok", "error", "tool_error", "busy", "timeout"].includes(reported)
        ? reported
        : res.ok
          ? "ok"
          : "error";
    if (outcome === "ok" && (requestId === null || res.status === 202))
      outcome = "notification";
    const region = String(r.cf?.country ?? "XX");
    ctx.waitUntil(
      hash(ip, env.IP_SALT).then((h) =>
        env.EVENTS.writeDataPoint({
          indexes: [entry.kind === "hub" ? hubSlug : entry.slug],
          blobs: [
            entry.kind === "hub" ? hubSlug : entry.slug,
            method,
            name,
            outcome,
            region,
            client,
            h,
            auth,
          ],
          doubles: [
            Date.now() - began,
            bytes.byteLength,
            Number(res.headers.get("X-Free-Credits") ?? 0),
          ],
        }),
      ),
    );
    const headers = new Headers({
      "Cache-Control": "no-store",
      "Content-Type": "application/json",
    });
    if (entry.kind === "remote") headers.set("X-MCP-Outcome", outcome);
    cors.forEach((v, k) => headers.set(k, v));
    for (const k of ["Retry-After", "Allow", "X-MCP-Cache", "WWW-Authenticate"])
      if (res.headers.has(k)) headers.set(k, res.headers.get(k)!);
    return new Response(bytes.byteLength ? bytes : null, {
      status: res.status,
      headers,
    });
  };
}
