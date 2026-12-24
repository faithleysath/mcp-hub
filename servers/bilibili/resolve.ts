import { ToolFault } from "../../shared/mcp";
import { bv } from "./shared";
export function invalid(): never {
  throw new ToolFault("Invalid or conflicting Bilibili ID, link or part");
}
export function link(input: string) {
  const url =
    input.match(/https?:\/\/[^\s<>"'，。！？、【】（）]+/i)?.[0] ??
    input.trim();
  const [base] = url.split("?", 1);
  return short.test(base) ? base : url;
}
export const short = /^https:\/\/b23\.tv\/[A-Za-z0-9_-]{1,64}$/;
export function resolve(raw: string) {
  const input = link(raw),
    ids: Record<string, string> = {};
  function put(k: string, v: string) {
    if (
      !(k === "bvid" ? bv : /^[1-9]\d{0,23}$/).test(v) ||
      (ids[k] && ids[k] !== v)
    )
      invalid();
    ids[k] = v;
  }
  function code(s: string) {
    if (bv.test(s)) return put("bvid", s);
    const m =
      /^(av|aid|uid|cid|ep|ss|md|room|fid|cv)?[:：\s]*(\d+)$/i.exec(s) ??
      invalid();
    const k = m[1]?.toLowerCase();
    put(!k || k === "av" ? "aid" : k, m[2]);
  }
  let query: URLSearchParams;
  if (/^https?:\/\//i.test(input)) {
    let u: URL;
    try {
      u = new URL(input);
    } catch {
      invalid();
    }
    if (
      !/(^|\.)bilibili\.com$/.test(u.hostname) ||
      u.port ||
      u.username ||
      u.password
    )
      invalid();
    const path = u.pathname;
    if (u.hostname === "live.bilibili.com")
      put(
        "room",
        (/^(?:\/(?:h5|blanc))?\/([1-9]\d{0,15})(?:\/|$)/.exec(path) ??
          invalid())[1],
      );
    else {
      if (u.hostname === "space.bilibili.com") put("uid", path.split("/")[1]);
      for (const s of path.split("/"))
        if (bv.test(s) || /^(av|ep|ss|md|cv)\d+$/i.test(s)) code(s);
      for (const [prefix, key] of [
        ["space", "uid"],
        ["favlist", "fid"],
        ["read/mobile", "cv"],
        ["read", "cv"],
        ["video", "aid"],
      ]) {
        const m = new RegExp("/" + prefix + "/(\\d+)(?:/|$)").exec(path);
        if (m) put(key, m[1]);
      }
    }
    query = u.searchParams;
  } else {
    const [s, q, extra] = input.split("?");
    if (extra !== undefined) invalid();
    code(s);
    query = new URLSearchParams(q);
  }
  for (const [k, v] of query)
    if (
      [
        "aid",
        "bvid",
        "uid",
        "cid",
        "ep",
        "ss",
        "md",
        "room",
        "fid",
        "cv",
        "p",
      ].includes(k)
    )
      put(k, v);
  const { p, ...rest } = ids;
  if (
    !Object.keys(rest).length ||
    Number(p) > 10000 ||
    (ids.aid && ids.bvid) ||
    (p && !ids.aid && !ids.bvid)
  )
    invalid();
  return { ...rest, ...(p ? { part: Number(p) } : {}) } as Record<
    string,
    string | number
  > & { aid?: string; bvid?: string; part?: number };
}
export function videoId(input: string, part?: number): Record<string, string> {
  const v = resolve(input);
  if (v.part && part && v.part !== part) invalid();
  return v.bvid ? { bvid: v.bvid } : v.aid ? { aid: v.aid } : invalid();
}
