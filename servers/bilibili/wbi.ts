import { createHash } from "node:crypto";
export function mix(img: string, sub: string) {
  const seed = [img, sub]
    .map((url) => new URL(url).pathname.split("/").pop()!.split(".")[0])
    .join("");
  if (!/^[a-f0-9]{64}$/i.test(seed)) throw Error("WBI");
  return [
    46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49,
    33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13,
  ]
    .map((i) => seed[i])
    .join("");
}
export function sign(url: URL, key: string) {
  url.searchParams.set("wts", String(Math.floor(Date.now() / 1000)));
  url.searchParams.sort();
  const q = [...url.searchParams]
    .map(([k, v]) => k + "=" + encodeURIComponent(v.replace(/[!'()*]/g, "")))
    .join("&");
  url.search =
    q +
    "&w_rid=" +
    createHash("md5")
      .update(q + key)
      .digest("hex");
}
