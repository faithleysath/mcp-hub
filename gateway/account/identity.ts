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
export async function login(env: Env, pending?: string) {
  const verifier = random();
  const state = await digest(verifier);
  const challenge = await s256(verifier);
  if (pending)
    await env.DB.prepare(
      "INSERT INTO oauth_requests(hash,payload,expires_at) VALUES(?,?,?)",
    )
      .bind(await digest(state), pending, Date.now() + 600000)
      .run();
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
        verifier + (pending ? ".oauth" : ""),
        600,
      ),
    }),
  );
}
export async function github(r: Request, env: Env) {
  const verifier = read(r, loginName).split(".")[0];
  const q = new URL(r.url).searchParams,
    code = q.get("code");
  if (
    !code ||
    !/^[a-f0-9]{64}$/.test(verifier) ||
    q.get("state") !== (await digest(verifier))
  )
    return deny();
  const resume = read(r, loginName).endsWith(".oauth");
  const pending = resume
    ? await env.DB.prepare(
        "DELETE FROM oauth_requests WHERE hash=? AND session_hash IS NULL AND expires_at>? RETURNING payload",
      )
        .bind(await digest(q.get("state")!), Date.now())
        .first<{ payload: string }>()
    : null;
  if (resume && !pending) return deny();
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
    `INSERT INTO users(id,github_id,github_login,created_at,status)
     VALUES(?,?,?,?,'active') ON CONFLICT(github_id) DO UPDATE SET github_login=excluded.github_login RETURNING id,status`,
  )
    .bind(crypto.randomUUID(), id, login, now)
    .first<{ id: string; status: string }>();
  if (user?.status === "disabled")
    return new Response("账号已停用，请联系管理员。", {
      status: 403,
      headers: { "Content-Type": "text/plain;charset=utf-8" },
    });
  if (!user || user.status !== "active") return deny();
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
  return redirect(
    pending ? "/authorize?" + pending.payload : "/account",
    headers,
  );
}
export async function session(r: Request, env: Env) {
  const sid = read(r, sessionName);
  if (!/^[a-f0-9]{64}$/.test(sid)) return null;
  const hash = await digest(sid);
  const row = await env.DB.prepare(
    "SELECT u.id,u.github_login AS login,u.status FROM web_sessions s JOIN users u ON u.id=s.user_id WHERE session_hash=? AND expires_at>? AND u.status IN ('active','disabled')",
  )
    .bind(hash, Date.now())
    .first<{ id: string; login: string; status: string }>();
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
