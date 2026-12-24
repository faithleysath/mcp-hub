import { createHash } from "node:crypto";
import { waitFor } from "./cache";
import { queue } from "./queue";
import { Fault, malformed } from "./failure";
export type Bootstrap = (path: string, signal: AbortSignal) => Promise<any>;
function single(
  path: string,
  ttl: number,
  extract: (d: any) => string,
  min = 0,
) {
  let job: Promise<string> | undefined,
    expires = 0,
    last = -Infinity;
  return (load: Bootstrap, signal: AbortSignal) => {
    signal.throwIfAborted();
    queue.guard();
    const now = Date.now();
    if (!job || now >= expires) {
      if (now - last < min)
        throw new Fault(
          "Session refresh pending",
          "BUSY",
          Math.ceil((last + min - now) / 1000),
        );
      last = now;
      expires = Infinity;
      job = load(path, AbortSignal.timeout(5000))
        .then(extract)
        .then((value) => {
          expires = Date.now() + ttl;
          return value;
        })
        .catch((e) => {
          job = undefined;
          queue.risk(e);
          throw e;
        });
    }
    return waitFor(job, signal);
  };
}
export const cookie = single(
  "/x/frontend/finger/spi",
  21600000,
  (d) => {
    // SPI appends a padded Base64 suffix to buvid4.
    if (
      typeof d.b_3 !== "string" ||
      !/^[a-zA-Z0-9_-]{1,128}$/.test(d.b_3) ||
      typeof d.b_4 !== "string" ||
      d.b_4.length > 128 ||
      !/^[a-zA-Z0-9_+/-]+={0,2}$/.test(d.b_4)
    )
      throw malformed();
    return "buvid3=" + d.b_3 + "; buvid4=" + d.b_4;
  },
  60000,
);
const wbi = single("/x/web-interface/nav", 1800000, (d) => {
  const seed = [d.wbi_img?.img_url, d.wbi_img?.sub_url]
    .map((url) => {
      const m = /^https?:\/\/[^/]+\/(?:[^/]+\/)*([a-f0-9]{32})\.[a-z]+$/i.exec(
        url,
      );
      if (!m) throw malformed();
      return m[1];
    })
    .join("");
  return [
    46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49,
    33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13,
  ]
    .map((i) => seed[i])
    .join("");
});
export async function sign(url: URL, load: Bootstrap, signal: AbortSignal) {
  const key = await wbi(load, signal);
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
