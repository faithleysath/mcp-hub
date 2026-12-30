import { sql } from "../../shared/d1";
import { createHmac } from "node:crypto";
import type { Env } from "../env";
import { sha256Hex as digest, s256 } from "../../shared/crypto";

export const origin = "https://mcp.isok.dev";
const callback = origin + "/auth/github/callback",
  sessionName = "__Host-hub",
  loginName = "__Host-login";
const random = () =>
  crypto.randomUUID().replaceAll("-", "") +
  crypto.randomUUID().replaceAll("-", "");
const cookie = (key: string, value: string, age: number) =>
  key +
  "=" +
  value +
  "; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=" +
  age;
function read(r: Request, key: string) {
  return (
    r.headers
      .get("Cookie")
      ?.split(/;\s*/)
      .find((x) => x.startsWith(key + "="))
      ?.slice(key.length + 1) ?? ""
  );
}
export const deny = (status = 403) => new Response(null, { status });
export function redirect(url: string, headers = new Headers()) {
  headers.set("Location", url);
  return new Response(null, { status: 303, headers });
}
// Bind the browser's PKCE verifier, resume query and expiry to GitHub's state.
const loginState = (env: Env, value: string) =>
  createHmac("sha256", env.GITHUB_CLIENT_SECRET).update(value).digest("hex");
export async function login(env: Env, pending?: string) {
  const verifier = random();
  if (pending && pending.length > 3500) return deny(400);
  const value = verifier + "." + (Date.now() + 600000) + "." + (pending ?? "");
  const state = loginState(env, value);
  const challenge = await s256(verifier);

  const params = new URLSearchParams({
    client_id: env.GITHUB_CLIENT_ID,
    redirect_uri: callback,
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  return redirect(
    "https://github.com/login/oauth/authorize?" + params,
    new Headers({
      "Set-Cookie": cookie(loginName, value, 600),
    }),
  );
}
export async function github(r: Request, env: Env) {
  const value = read(r, loginName);
  const [verifier, expires, ...query] = value.split(".");
  const pending = query.join(".");
  const q = new URL(r.url).searchParams,
    code = q.get("code");
  if (
    !code ||
    !verifier ||
    !/^[a-f0-9]{64}$/.test(verifier) ||
    value.length > 3600 ||
    !(Number(expires) > Date.now()) ||
    q.get("state") !== loginState(env, value)
  )
    return deny();
  const options = {
    // Workers rejects "error" without fetch_redirect_error. Both !ok checks reject 3xx.
    redirect: "manual" as const,
    signal: AbortSignal.timeout(10000),
  };
  const res = await fetch("https://github.com/login/oauth/access_token", {
    ...options,
    method: "POST",
    headers: { Accept: "application/json" },
    body: new URLSearchParams({
      client_id: env.GITHUB_CLIENT_ID,
      client_secret: env.GITHUB_CLIENT_SECRET,
      code,
      redirect_uri: callback,
      code_verifier: verifier,
    }),
  });
  if (!res.ok) return deny(502);
  const token = (await res.json<{ access_token: string }>()).access_token;
  if (!token) return deny();
  const profile = await fetch("https://api.github.com/user", {
    ...options,
    headers: { Authorization: "Bearer " + token, "User-Agent": "mcp-hub" },
  });
  if (!profile.ok) return deny(502);
  const { id, login } = await profile.json<{ id: number; login: string }>();
  if (
    !Number.isSafeInteger(id) ||
    id <= 0 ||
    String(id) !== env.OWNER_GITHUB_ID ||
    !login
  )
    return deny();
  const now = Date.now(),
    sid = random(),
    ttl = 604800;
  await sql`INSERT INTO web_sessions VALUES(${await digest(sid)},${login},${now + ttl * 1000})`
    .prepare(env.DB)
    .run();
  const headers = new Headers();
  headers.append("Set-Cookie", cookie(loginName, "", 0));
  headers.append("Set-Cookie", cookie(sessionName, sid, ttl));
  return redirect(pending ? "/authorize?" + pending : "/account", headers);
}
export async function session(r: Request, env: Env) {
  const sid = read(r, sessionName);
  if (!/^[a-f0-9]{64}$/.test(sid)) return null;
  const hash = await digest(sid);
  const row =
    await sql`SELECT github_login AS login FROM web_sessions WHERE session_hash=${hash} AND expires_at>${Date.now()}`
      .prepare(env.DB)
      .first<{ login: string }>();
  return row && { ...row, hash, csrf: await digest("csrf:" + sid) };
}
export async function logout(env: Env, hash: string) {
  await env.DB.prepare("DELETE FROM web_sessions WHERE session_hash=?")
    .bind(hash)
    .run();
  return new Response(null, {
    status: 204,
    headers: { "Set-Cookie": cookie(sessionName, "", 0) },
  });
}
