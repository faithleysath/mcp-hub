import { ed25519 } from "@noble/curves/ed25519.js";
import { Buffer } from "node:buffer";
import { z } from "zod";
import { boundedBody } from "../../../shared/body";
import { manifest, proof, pairProof } from "../../../shared/device";
import type { Env } from "../index";
import { deny } from "./identity";
import { ledger } from "./quota";

const path = "/api/devices/ws";
const encode = new TextEncoder();
async function hash(code: string) {
  return Buffer.from(
    await crypto.subtle.digest("SHA-256", encode.encode(code)),
  ).toString("hex");
}
async function verify(key: string, sig: string, message: string) {
  try {
    const raw = new Uint8Array(Buffer.from(key, "base64url"));
    if (Buffer.from(raw).toString("base64url") !== key || sig.length !== 86)
      return false;
    const point = ed25519.Point.fromBytes(raw);
    if (point.isSmallOrder() || !point.isTorsionFree()) return false;
    const pub = await crypto.subtle.importKey("raw", raw, "Ed25519", false, [
      "verify",
    ]);
    return await crypto.subtle.verify(
      "Ed25519",
      pub,
      new Uint8Array(Buffer.from(sig, "base64url")),
      encode.encode(message),
    );
  } catch {
    return false;
  }
}
async function body(r: Request) {
  const data = await boundedBody(r, 8192);
  try {
    return JSON.parse(new TextDecoder().decode(data));
  } catch {
    return null;
  }
}
export async function pair(r: Request, env: Env) {
  const input = z
    .object({
      code: z.string().length(43),
      publicKey: z.string().length(43),
      signature: z.string().length(86),
    })
    .safeParse(await body(r));
  if (!input.success) return deny(400);
  const { code, publicKey, signature } = input.data;
  if (!(await verify(publicKey, signature, pairProof(code, publicKey))))
    return deny(400);
  const id = crypto.randomUUID(),
    digest = await hash(code),
    now = Date.now();
  const [insert] = await env.DB.batch<{ user_id: string }>([
    env.DB.prepare(
      "INSERT INTO devices(id,user_id,name,pubkey_ed25519,capabilities_json,created_at) SELECT ?,user_id,device_name,?,'{}',? FROM device_pairings WHERE code_hash=? AND consumed_at IS NULL AND expires_at>? RETURNING user_id",
    ).bind(id, publicKey, now, digest, now),
    env.DB.prepare(
      "UPDATE device_pairings SET consumed_at=? WHERE code_hash=? AND consumed_at IS NULL AND expires_at>?",
    ).bind(now, digest, now),
  ]);
  return insert.results.length
    ? Response.json({
        deviceId: id,
        userId: insert.results[0].user_id,
        wsPath: path,
      })
    : deny(403);
}
export async function connect(r: Request, env: Env) {
  if (r.headers.get("Upgrade")?.toLowerCase() !== "websocket") return deny(426);
  const get = (k: string) => r.headers.get("X-Device-" + k) ?? "";
  const id = get("Id"),
    time = get("Time"),
    nonce = get("Nonce");
  if (
    !z.uuid().safeParse(id).success ||
    !/^\d{13}$/.test(time) ||
    Math.abs(Date.now() - Number(time)) > 60000 ||
    !z.uuid().safeParse(nonce).success
  )
    return deny(401);
  const row = await env.DB.prepare(
    "SELECT user_id,pubkey_ed25519 FROM devices WHERE id=? AND revoked_at IS NULL",
  )
    .bind(id)
    .first<{ user_id: string; pubkey_ed25519: string }>();
  if (!row) return deny(403);
  if (
    !(await verify(
      row.pubkey_ed25519,
      get("Signature"),
      proof(id, time, nonce),
    ))
  )
    return deny(401);
  const user = row.user_id;
  return env.USERS.get(env.USERS.idFromName(user)).fetch("https://user/ws", {
    headers: { Upgrade: "websocket", id, user, nonce, time },
  });
}
export async function devices(env: Env, user: string) {
  const { results } = await env.DB.prepare(
    "SELECT id,name,manifest_json FROM devices WHERE user_id=? AND revoked_at IS NULL ORDER BY created_at,id",
  )
    .bind(user)
    .all<{ id: string; name: string; manifest_json: string | null }>();
  return results.map(({ id, name, manifest_json }) => ({
    id,
    name,
    ...(manifest_json
      ? manifest.parse(JSON.parse(manifest_json))
      : { tools: [], bilibili: false }),
  }));
}
export async function manage(r: Request, env: Env, user: string, p: string) {
  if (p === "/api/me/devices") {
    if (r.method === "GET") {
      const online = await ledger<string[]>(env, user, { op: "online" });
      return Response.json(
        (await devices(env, user)).map(({ id, name, tools, bilibili }) => ({
          id,
          name,
          bilibili,
          online: online.includes(id),
          tools: tools.map((t) => t.name),
        })),
      );
    }
    if (r.method === "POST") {
      const name = z
        .string()
        .trim()
        .min(1)
        .max(64)
        .safeParse((await body(r))?.name);
      if (!name.success) return deny(400);
      const code = Buffer.from(
          crypto.getRandomValues(new Uint8Array(32)),
        ).toString("base64url"),
        expiresAt = Date.now() + 300000;
      await env.DB.prepare(
        "INSERT INTO device_pairings(code_hash,user_id,device_name,expires_at) VALUES(?,?,?,?)",
      )
        .bind(await hash(code), user, name.data, expiresAt)
        .run();
      return Response.json({ code, expiresAt });
    }
  }
  const id = p.split("/").at(-1);
  if (r.method === "DELETE" && p === "/api/me/devices/" + id && id) {
    const row = await env.DB.prepare(
      "UPDATE devices SET revoked_at=COALESCE(revoked_at,?) WHERE id=? AND user_id=? RETURNING id",
    )
      .bind(Date.now(), id, user)
      .first();
    if (!row) return deny(404);
    await ledger(env, user, { op: "revoke", device: id });
    return new Response(null, { status: 204 });
  }
  return deny(405);
}
