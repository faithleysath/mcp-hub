import type { Env } from "../index";
import { digest } from "../feedback";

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
export async function login(env: Env, query = "") {
  if (query.length > 2400) return deny(400);
  const verifier = random();
  const state = await digest(verifier);
  const challenge = btoa(
    String.fromCharCode(
      ...new Uint8Array(
        await crypto.subtle.digest(
          "SHA-256",
          new TextEncoder().encode(verifier),
        ),
      ),
    ),
  )
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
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
      "Set-Cookie": cookie(
        loginName,
        verifier + "." + encodeURIComponent(query),
        600,
      ),
    }),
  );
}
export async function github(r: Request, env: Env) {
  const data = read(r, loginName),
    verifier = data.slice(0, 64);
  const q = new URL(r.url).searchParams,
    code = q.get("code");
  if (!code || data[64] !== "." || q.get("state") !== (await digest(verifier)))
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
  if (!Number.isSafeInteger(id) || id <= 0 || !login) return deny();
  const now = Date.now(),
    sid = random(),
    ttl = 604800;
  const user = await env.DB.prepare(
    "INSERT INTO users(id,github_id,github_login,created_at) VALUES(?,?,?,?) ON CONFLICT(github_id) DO UPDATE SET github_login=excluded.github_login RETURNING id,status",
  )
    .bind(crypto.randomUUID(), id, login, now)
    .first<{ id: string; status: string }>();
  if (user?.status !== "active") return deny();
  await env.DB.batch([
    env.DB.prepare("DELETE FROM web_sessions WHERE expires_at<=?").bind(now),
    env.DB.prepare("INSERT INTO web_sessions VALUES(?,?,?)").bind(
      await digest(sid),
      user.id,
      now + ttl * 1000,
    ),
  ]);
  const headers = new Headers();
  headers.append("Set-Cookie", cookie(loginName, "", 0));
  headers.append("Set-Cookie", cookie(sessionName, sid, ttl));
  const query = decodeURIComponent(data.slice(65));
  return redirect(
    query.startsWith("?") ? "/oauth/authorize" + query : "/",
    headers,
  );
}
export async function session(r: Request, env: Env) {
  const sid = read(r, sessionName);
  if (!/^[a-f0-9]{64}$/.test(sid)) return null;
  const hash = await digest(sid);
  const row = await env.DB.prepare(
    "SELECT u.id,u.github_login AS login FROM web_sessions s JOIN users u ON u.id=s.user_id WHERE session_hash=? AND expires_at>? AND status='active'",
  )
    .bind(hash, Date.now())
    .first<{ id: string; login: string }>();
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
