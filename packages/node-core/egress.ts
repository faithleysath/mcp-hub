import { lookup } from "node:dns/promises";
import { Agent, get } from "node:https";
import { gunzipSync, inflateSync, brotliDecompressSync } from "node:zlib";
import ip from "ipaddr.js";
import { invocation, type Invocation } from "../../shared/device.ts";

const routes = new Map([
  ["/x/web-interface/nav", ""],
  ["/x/player/wbi/v2", "aid cid wts w_rid"],
  ["/x/web-interface/view/conclusion/get", "aid cid up_mid wts w_rid"],
  ["/x/v3/fav/folder/created/list-all", "up_mid"],
  ["/x/v3/fav/resource/list", "media_id pn ps"],
  ["/x/v2/history/toview", ""],
  ["/x/web-interface/history/cursor", "max view_at business ps"],
]);
export function publicAddress(address: string) {
  if (address.includes("%") || !ip.isValid(address)) return false;
  const a = ip.process(address);
  if (a.range() !== "unicast") return false;
  if (a.kind() === "ipv6")
    return (
      (a as ip.IPv6).match(ip.parse("2000::") as ip.IPv6, 3) &&
      !(a as ip.IPv6).match(ip.parse("3fff::") as ip.IPv6, 20)
    );
  return !/^192\.88\.99\./.test(a.toString());
}
export function policy(input: unknown) {
  const req = invocation.parse(input);
  if (req.kind !== "http") throw Error("policy");
  const url = new URL(req.url);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    url.hash
  )
    throw Error("policy");
  const api = url.hostname === "api.bilibili.com";
  const keys = api
    ? routes.get(url.pathname)
    : url.hostname === "aisubtitle.hdslb.com" &&
        /^\/bfs\/(?:ai_subtitle\/(?:prod\/)?|subtitle\/)[a-zA-Z0-9_-]+(?:\.json)?$/.test(
          url.pathname,
        ) &&
        !/(?:^|\/)(?:\.|%2e){2}(?:\/|$)/i.test(req.url)
      ? "auth_key deadline gen osl oi platform sign upsig uipk uifmt mid ost cdnid trid nbs nettype bwsk"
      : undefined;
  if (
    keys === undefined ||
    req.credentialProfile !== (api ? "bilibili" : undefined)
  )
    throw Error("policy");
  const seen = new Set();
  for (const [k, v] of url.searchParams) {
    if (
      !k ||
      !keys.split(" ").includes(k) ||
      seen.has(k) ||
      !/^[-.\w]+$/.test(v)
    )
      throw Error("query");
    seen.add(k);
  }
  return { url, api };
}
export async function bounded(stream: AsyncIterable<Uint8Array>, max: number) {
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for await (const part of stream) {
    if ((bytes += part.length) > max) throw Error("limit");
    chunks.push(part);
  }
  return Buffer.concat(chunks);
}
export async function decode(
  stream: AsyncIterable<Uint8Array>,
  encoding?: string,
) {
  const max = 1048576,
    raw = await bounded(stream, max);
  const decoder =
    encoding === "gzip"
      ? gunzipSync
      : encoding === "deflate"
        ? inflateSync
        : encoding === "br"
          ? brotliDecompressSync
          : null;
  if (!decoder && encoding && encoding !== "identity") throw Error("encoding");
  return JSON.parse(
    (decoder ? decoder(raw, { maxOutputLength: max }) : raw).toString("utf8"),
  );
}
export async function egress(
  req: Invocation,
  cookie: string | undefined,
  signal: AbortSignal,
) {
  const { url, api } = policy(req);
  if (!cookie) throw Error("disabled");
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(10000)]);
  timeout.throwIfAborted();
  const addresses = await new Promise<Awaited<ReturnType<typeof resolveHost>>>(
    (resolve, reject) => {
      const abort = () => reject(Error("timeout"));
      timeout.addEventListener("abort", abort, { once: true });
      resolveHost(url.hostname)
        .then(resolve, reject)
        .finally(() => timeout.removeEventListener("abort", abort));
    },
  );
  timeout.throwIfAborted();
  if (!addresses.length || !addresses.every((x) => publicAddress(x.address)))
    throw Error("dns");
  const pinned = addresses[0];
  const agent = new Agent({
    keepAlive: false,
    lookup: (_host, opts, cb) =>
      opts.all ? cb(null, [pinned]) : cb(null, pinned.address, pinned.family),
  });
  try {
    return await new Promise((resolve, reject) => {
      get(
        url.href,
        {
          agent,
          signal: timeout,
          servername: url.hostname,
          rejectUnauthorized: true,
          headers: {
            "User-Agent": "Mozilla/5.0",
            Referer: "https://www.bilibili.com/",
            ...(api ? { Cookie: cookie } : {}),
          },
        },
        (res) => {
          if (res.statusCode !== 200) {
            res.destroy();
            reject(Error("status"));
            return;
          }
          decode(res, res.headers["content-encoding"]).then(resolve, reject);
        },
      ).on("error", reject);
    });
  } finally {
    agent.destroy();
  }
}
function resolveHost(host: string) {
  return lookup(host, { all: true, verbatim: true });
}
