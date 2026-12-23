import { ToolFault, TransportFault } from "../../shared/mcp";
import { createHash } from "node:crypto";
import { get } from "node:https";
import { inflateRawSync, inflateSync, gunzipSync } from "node:zlib";
export class Fault extends ToolFault {
  constructor(message: string, readonly code?: number | string) {
    super(message);
  }
}
export function isRiskBlocked(err: unknown) {
  return err instanceof Fault && (
    err.code === 412 || err.code === -352 ||
    (err.code == null && /^(412|-352) /.test(err.message))
  );
}
export class Queue {
  private active = 0;
  private starts: number[] = [];
  private waiting: (() => void)[] = [];
  private timer?: ReturnType<typeof setTimeout>;
  private blocked = 0;
  private until = 0;
  private pump() {
    clearTimeout(this.timer);
    if (!this.waiting.length || this.active >= 3) return;
    const now = Date.now();
    this.starts = this.starts.filter((t) => t > now - 60000);
    const delay = Math.max(
      (this.starts.at(-1) ?? -Infinity) + 350 - now,
      this.starts.length >= 100 ? this.starts[0] + 60000 - now : 0,
    );
    if (delay > 0 && now >= this.until) {
      this.timer = setTimeout(() => this.pump(), delay);
      return;
    }
    this.waiting.shift()!();
    this.pump();
  }
  run<T>(job: () => Promise<T>, signal: AbortSignal): Promise<T> {
    return new Promise((resolve, reject) => {
      if (this.waiting.length >= 16 || Date.now() < this.until)
        return reject(new TransportFault(429, "429 busy; retry later"));
      signal.throwIfAborted();
      const abort = () => {
        this.waiting.splice(this.waiting.indexOf(start), 1);
        reject(signal.reason);
      };
      const start = () => {
        signal.removeEventListener("abort", abort);
        if (Date.now() < this.until)
          return reject(new TransportFault(429, "429 busy; wait for cooldown"));
        this.starts.push(Date.now());
        this.active++;
        job()
          .then(
            (v) => {
              this.blocked = 0;
              resolve(v);
            },
            (err) => {
              if (isRiskBlocked(err)) {
                if (++this.blocked >= 3) {
                  this.until = Date.now() + 300000;
                  this.blocked = 0;
                }
              } else this.blocked = 0;
              reject(err);
            },
          )
          .finally(() => {
            this.active--;
            this.pump();
          });
      };
      signal.addEventListener("abort", abort, { once: true });
      this.waiting.push(start);
      this.pump();
    });
  }
}
const queue = new Queue();
const hints: Record<string, string> = {
  "412": "Rate limited; retry later",
  "-352": "Rate limited; retry later",
  "-403": "Request denied; check arguments",
  "-404": "Resource not found; check the ID",
  "-101": "Login required; choose a public resource",
};
function check(code: number) {
  if (!Number.isSafeInteger(code)) throw new Fault("Invalid upstream code", "INVALID_RESPONSE");
  if (code === 429) throw new TransportFault(429);
  if (code !== 0)
    throw new Fault(
      hints[code] ?? `Upstream error (${code}); ${code >= 500 ? "retry later" : "check arguments"}`,
      code,
    );
}
function request(url: URL, signal: AbortSignal, xml: boolean): Promise<string> {
  const cap = (xml ? 4 : 2) * 1024 * 1024;
  return new Promise((resolve, reject) => {
    const req = get(
      url.href,
      {
        signal,
        headers: {
          "User-Agent": "Mozilla/5.0",
          Referer: "https://www.bilibili.com/",
          "Accept-Encoding": "identity",
        },
      },
      async (res) => {
        try {
          if (res.statusCode !== 200) check(res.statusCode ?? 502);
          const chunks: Buffer[] = [];
          let size = 0;
          for await (const chunk of res) {
            if ((size += chunk.length) > cap)
              throw new Fault("Response too large; choose another resource", "TOO_LARGE");
            chunks.push(chunk);
          }
          let b: Buffer = Buffer.concat(chunks);
          const enc = res.headers["content-encoding"],
            opts = { maxOutputLength: cap };
          if (enc === "deflate") {
            try {
              b = inflateSync(b, opts);
            } catch (err: any) {
              if (err.code !== "Z_DATA_ERROR") throw err;
              b = inflateRawSync(b, opts);
            }
          } else if (enc === "gzip") b = gunzipSync(b, opts);
          resolve(b.toString());
        } catch (err) {
          res.destroy();
          reject(err);
        }
      },
    );
    req.on("error", reject);
  });
}
const cache = new Map<
  string,
  { value: string; expires: number; size: number }
>();
let bytes = 0;
function remove(key: string) {
  bytes -= cache.get(key)!.size;
  cache.delete(key);
}
let wbi: Promise<string> | undefined,
  expires = 0;
async function sign(url: URL, signal: AbortSignal) {
  if (!wbi || Date.now() >= expires) {
    expires = Date.now() + 1800000;
    wbi = api("/x/web-interface/nav", {}, signal)
      .then(({ wbi_img }) => {
        const seed = [wbi_img.img_url, wbi_img.sub_url]
          .map((s) => s.split("/").pop().split(".")[0])
          .join("");
        return [
          46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43,
          5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13,
        ]
          .map((i) => seed[i])
          .join("");
      })
      .catch((e) => {
        wbi = undefined;
        throw e;
      });
  }
  const key = await wbi;
  url.searchParams.set("wts", String(Math.floor(Date.now() / 1000)));
  url.searchParams.sort();
  const query = [...url.searchParams]
    .map(([k, v]) => k + "=" + encodeURIComponent(v.replace(/[!'()*]/g, "")))
    .join("&");
  url.search =
    query +
    "&w_rid=" +
    createHash("md5")
      .update(query + key)
      .digest("hex");
}
export async function api(
  path: string,
  params: Record<string, string | number>,
  signal: AbortSignal,
  onCache?: (hit:boolean)=>void,
): Promise<any> {
  const url = new URL(path, "https://api.bilibili.com");
  for (const [k, v] of Object.entries(params))
    url.searchParams.set(k, String(v));
  const key = url.href,
    hit = cache.get(key);
  if (hit) {
    remove(key);
    if (hit.expires > Date.now()) {
      cache.set(key, hit);
      bytes += hit.size;
      onCache?.(true);
      return JSON.parse(hit.value);
    }
  }
  onCache?.(false);
  const xml = url.hostname === "comment.bilibili.com",
    nav = url.pathname === "/x/web-interface/nav";
  if (path.includes("/wbi/")) await sign(url, signal);
  return queue.run(async () => {
    const timeout = AbortSignal.timeout(5000);
    let raw: string;
    try {
      raw = await request(url, AbortSignal.any([signal, timeout]), xml);
    } catch (e) {
      if (timeout.aborted) throw timeout.reason;
      throw e;
    }
    let result: any = raw;
    if (!xml) {
      // Keep identifiers beyond JS safe integer precision intact.
      const d = JSON.parse(
        raw,
        (_key: string, value: unknown, context?: { source?: string }) =>
          typeof value === "number" &&
          Number.isInteger(value) &&
          !Number.isSafeInteger(value)
            ? (context?.source ?? value)
            : value,
      );
      if (nav && d.code === -101 && d.data?.wbi_img) return d.data;
      check(d.code);
      result = d.data ?? d.result ?? d.list;
      if (result == null) throw new Fault("Content not found; check the ID", "NOT_FOUND");
    }
    if (!nav) {
      const value = JSON.stringify(result),
        size = Buffer.byteLength(value) + Buffer.byteLength(key);
      if (cache.has(key)) remove(key);
      cache.set(key, { value, size, expires: Date.now() + 30000 });
      bytes += size;
      while (cache.size > 512 || bytes > 16 * 1024 * 1024)
        remove(cache.keys().next().value!);
    }
    return result;
  }, signal);
}
