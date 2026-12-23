import { ToolFault } from "../../shared/mcp";
import { boundedBody, TooLarge } from "../../shared/crypto";
import { deviceId, guestName, weapi, eapi, eapiResDecrypt } from "./protocol";
export class Failure extends ToolFault {
  constructor(
    message: string,
    readonly code: number | string = "INVALID_RESPONSE",
  ) {
    super(message);
  }
}
type Mode = "get" | "post" | "weapi" | "eapi";
type Params = Record<string, string | number | boolean>;
async function request(
  signal: AbortSignal,
  path: string,
  args: Params,
  mode: Mode,
  cookie = "",
) {
  if (!/^[\w-]+(?:\/[\w-]+)*$/.test(path)) throw new Failure("无效路由");
  const url = new URL(
    mode === "eapi"
      ? "https://interface.music.163.com/eapi/" + path
      : "https://music.163.com/" +
          (mode === "weapi" ? "weapi" : "api") +
          "/" +
          path,
  );
  const form = new URLSearchParams(
    mode === "weapi"
      ? weapi(args)
      : mode === "eapi"
        ? eapi(path, args)
        : Object.entries(args).map(([k, v]) => [k, String(v)]),
  );
  const get = mode === "get";
  if (get) url.search = form.toString();
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.throwIfAborted();
  signal.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(abort, 6000);
  try {
    const init: RequestInit & { credentials: "omit" } = {
      method: get ? "GET" : "POST",
      redirect: "manual",
      credentials: "omit",
      signal: controller.signal,
    };
    if (!get || cookie)
      init.headers = {
        Referer: "https://music.163.com/",
        ...(!get
          ? { "Content-Type": "application/x-www-form-urlencoded" }
          : {}),
        ...(cookie ? { Cookie: cookie } : {}),
      };
    if (!get) init.body = form.toString();
    const r = await fetch(url.toString(), init);
    if (!r.ok) throw new Failure("网易云 HTTP " + r.status, r.status);
    const bytes = await boundedBody(r, 4 * 1024 * 1024);
    let raw = new TextDecoder().decode(bytes);
    if (mode === "eapi" && !raw.trimStart().startsWith("{"))
      raw = eapiResDecrypt(bytes);
    const data = JSON.parse(raw, (_k, v, ctx?: { source: string }) =>
      typeof v === "number" &&
      Number.isInteger(v) &&
      !Number.isSafeInteger(v) &&
      ctx
        ? ctx.source
        : v,
    );
    if (data?.code !== 200 || data.success === false)
      throw new Failure(
        "网易云业务错误：" +
          (Number.isInteger(data?.code) ? data.code : "无效响应"),
        Number.isInteger(data?.code) ? data.code : undefined,
      );
    return { data, headers: r.headers };
  } catch (e) {
    if (e instanceof Failure) throw e;
    if (e instanceof TooLarge) throw new Failure("网易云响应超过 4 MiB");
    throw controller.signal.aborted
      ? new Failure("网易云请求超时", "TIMEOUT")
      : new Failure("网易云请求失败或响应无效", "UPSTREAM");
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
  }
}
// 只在当前边缘实例保存匿名凭据，不写入公共响应缓存。
let guest = "",
  nmtid = "",
  expires = 0,
  cooldown = 0;
async function register(signal: AbortSignal) {
  const { headers } = await request(
    signal,
    "register/anonimous",
    { username: guestName() },
    "weapi",
    nmtid ? "NMTID=" + nmtid : "",
  );
  const cookies =
    headers.getSetCookie?.().join(", ") ?? headers.get("set-cookie") ?? "";
  const token = cookies.match(/(?:^|,\s*)MUSIC_A=([^;,\s]+)/)?.[1];
  nmtid = cookies.match(/(?:^|,\s*)NMTID=([^;,\s]+)/)?.[1] ?? nmtid;
  if (!token || !nmtid) throw new Failure("匿名服务不可用");
  expires = Date.now() + 30 * 60_000;
  return (guest =
    "MUSIC_A=" +
    token +
    "; NMTID=" +
    nmtid +
    "; deviceId=" +
    deviceId +
    "; os=pc");
}
export function client(signal: AbortSignal) {
  return async (path: string, args: Params = {}, mode: Mode = "get") => {
    if (path !== "discovery/simiArtist")
      return (await request(signal, path, args, mode)).data;
    if (cooldown > Date.now())
      throw new Failure("相似歌手暂不可用", "COOLDOWN");
    try {
      const cookie = expires > Date.now() ? guest : await register(signal);
      return (await request(signal, path, args, mode, cookie)).data;
    } catch (e) {
      if (
        !guest ||
        expires <= Date.now() ||
        (e instanceof Failure &&
          [-460, -462, 301, 406, 403, 429].includes(Number(e.code)))
      ) {
        cooldown = Date.now() + 60_000;
        expires = 0;
      }
      throw e;
    }
  };
}
export type Get = ReturnType<typeof client>;
