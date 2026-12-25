import { get } from "node:https";
import { inflateRawSync, inflateSync, gunzipSync } from "node:zlib";
import { check, malformed, Fault } from "./failure";
import { cookie, sign } from "./session";
import { queue } from "./queue";
import { Dependencies } from "./cache";
import { ttl, mediaIdTTL } from "../contracts";
const routes = new Map<string, number>([
  ["/x/web-interface/wbi/view/detail", ttl.get_video],
  ["/x/web-interface/view", ttl.get_video],
  ["/x/web-interface/archive/related", ttl.get_related],
  ["/x/player/online/total", ttl.get_online],
  ["/x/v2/reply/wbi/main", ttl.get_comments],
  ["/x/v2/reply/reply", ttl.get_comment_replies],
  ["/x/v1/dm/list.so", ttl.get_danmaku],
  ["/x/web-interface/wbi/search/type", ttl.search],
  ["/x/web-interface/wbi/search/square", ttl.get_hot_search],
  ["https://s.search.bilibili.com/main/suggest", ttl.get_search_suggestions],
  ["/x/web-interface/ranking/v2", ttl.get_ranking],
  ["/x/web-interface/popular/series/list", ttl.list_weekly_issues],
  ["/x/web-interface/popular/series/one", ttl.get_weekly_videos],
  ["/x/web-interface/popular/precious", ttl.get_essentials],
  ["https://s.search.bilibili.com/main/hotword", ttl.get_hot_search],
  ["/x/web-interface/popular", ttl.get_popular],
  ["/x/web-interface/card", ttl.get_user],
  ["/x/relation/stat", ttl.get_user],
  ["/x/polymer/web-space/seasons_series_list", ttl.list_user_collections],
  ["/x/polymer/web-space/seasons_archives_list", ttl.list_collection_videos],
  ["/x/space/wbi/article", ttl.list_user_articles],
  ["/x/article/viewinfo", ttl.get_article],
  ["/x/v3/fav/folder/created/list-all", ttl.list_fav_folders],
  ["/x/v3/fav/resource/list", ttl.list_fav_items],
  ["/pgc/review/user", mediaIdTTL],
  ["/pgc/season/index/condition", ttl.list_season_filters],
  ["/pgc/season/index/result", ttl.discover_seasons],
  ["/pgc/web/timeline", ttl.get_season_timeline],
  ["/pgc/web/rank/list", ttl.get_season_ranking],
  ["/pgc/view/web/season", ttl.get_season],
  ["https://api.live.bilibili.com/room/v1/Area/getList", ttl.list_live_areas],
  ["https://api.live.bilibili.com/room/v1/Room/room_init", ttl.get_live_room],
  ["https://api.live.bilibili.com/room/v1/Room/get_info", ttl.get_live_room],
]);
const base = "https://api.bilibili.com";
export function decode(raw: string, path: string, retry?: number) {
  if (path === "/x/v1/dm/list.so") {
    if (
      !/^\s*(?:<\?xml[^>]*>\s*)?<i>[\s\S]*<\/i>\s*$/.test(raw) ||
      /<!DOCTYPE|<!ENTITY/i.test(raw)
    )
      throw malformed();
    return raw;
  }
  let d;
  try {
    d = JSON.parse(
      raw,
      (_key: string, value: unknown, context?: { source?: string }) =>
        typeof value === "number" &&
        Number.isInteger(value) &&
        !Number.isSafeInteger(value)
          ? (context?.source ?? value)
          : value,
    );
  } catch {
    throw malformed();
  }
  if (d?.data?.v_voucher != null) check(-352, retry);
  if (path === "/x/web-interface/nav" && d?.code === -101 && d.data?.wbi_img)
    return d.data;
  check(d?.code, retry);
  if (path === "/x/v3/fav/folder/created/list-all" && d.data === null)
    return { list: [] };
  const value =
    (path.startsWith("/pgc/") && !path.startsWith("/pgc/season/index/")) ||
    path === "/main/suggest"
      ? d.result
      : path === "/main/hotword"
        ? d.list
        : d.data;
  if (
    !value ||
    typeof value !== "object" ||
    (path === "/x/web-interface/wbi/view/detail" && !value.View)
  )
    throw malformed();
  return value;
}
export function headers(url: URL, anon: string) {
  const path = url.pathname,
    site =
      url.hostname === "api.live.bilibili.com"
        ? "live"
        : path.includes("/search/") || path.startsWith("/main/")
          ? "search"
          : /^\/x\/(space|relation|polymer\/web-space)\//.test(path) ||
              path.endsWith("/card")
            ? "space"
            : "www";
  const Origin = "https://" + site + ".bilibili.com";
  return {
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
    "Accept-Encoding": "identity",
    Origin,
    Referer:
      Origin +
      (site !== "www"
        ? "/"
        : path.startsWith("/pgc/")
          ? "/bangumi/"
          : "/video/"),
    ...(anon ? { Cookie: anon } : {}),
  };
}
function request(url: URL, signal: AbortSignal, anon = ""): Promise<any> {
  const xml = url.pathname === "/x/v1/dm/list.so";
  const cap = (xml ? 4 : 2) * 1024 * 1024;
  return new Promise((resolve, reject) => {
    const req = get(
      url.href,
      {
        signal,
        headers: headers(url, anon),
      },
      async (res) => {
        try {
          const retryHeader = res.headers["retry-after"];
          const delay = retryHeader
            ? /^\d+$/.test(retryHeader)
              ? Number(retryHeader)
              : Math.max(
                  0,
                  Math.ceil((Date.parse(retryHeader) - Date.now()) / 1000),
                )
            : undefined;
          const retry = Number.isSafeInteger(delay) ? delay : undefined;
          if (res.statusCode !== 200) check(res.statusCode ?? 502, retry);
          const chunks: Buffer[] = [];
          let size = 0;
          for await (const chunk of res) {
            if ((size += chunk.length) > cap)
              throw new Fault(
                "Response too large; choose another resource",
                "TOO_LARGE",
              );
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
          else if (enc && enc !== "identity") throw malformed();
          resolve(
            decode(
              new TextDecoder("utf-8", { fatal: true }).decode(b),
              url.pathname,
              retry,
            ),
          );
        } catch (err) {
          res.destroy();
          reject(err instanceof Fault ? err : malformed());
        }
      },
    );
    req.on("error", (e) => reject(signal.aborted ? signal.reason : e));
  });
}

const bootstrap = (path: string, signal: AbortSignal) =>
  queue.run(() => request(new URL(path, base), signal), signal);
export type Api = (
  path: string,
  params: Record<string, string | number>,
  signal: AbortSignal,
) => Promise<any>;
// Validate individual upstream pages before the merged tool result is admitted.
export function nonemptyPage(path: string, data: any) {
  switch (path) {
    case "/x/web-interface/wbi/search/type":
      return !!data.result?.length;
    case "/x/web-interface/popular":
    case "/pgc/season/index/result":
      return !!data.list?.length;
    case "/x/v2/reply/reply":
      return !!data.replies?.length;
    case "/x/polymer/web-space/seasons_series_list":
      return !!(
        data.items_lists?.seasons_list?.length ||
        data.items_lists?.series_list?.length
      );
    case "/x/polymer/web-space/seasons_archives_list":
      return !!data.archives?.length;
    case "/x/space/wbi/article":
      return !!data.articles?.length;
    case "/x/v3/fav/resource/list":
      return !!data.medias?.length;
    default:
      return true;
  }
}
export function client(deps: Dependencies): Api {
  return async (path, params, signal) => {
    const seconds =
      path === "/x/web-interface/wbi/search/type" &&
      params.search_type === "live_room"
        ? 30
        : routes.get(path);
    if (!seconds) throw new Fault("Unknown upstream route");
    const url = new URL(path, base);
    for (const [k, v] of Object.entries(params))
      url.searchParams.set(k, String(v));
    url.searchParams.sort();
    return deps.load(
      url.href,
      seconds,
      signal,
      async () => {
        queue.guard();
        const deadline = AbortSignal.timeout(18000);
        const anon =
          url.hostname === "s.search.bilibili.com"
            ? ""
            : await cookie(bootstrap, deadline);
        if (path.includes("/wbi/")) await sign(url, bootstrap, deadline);
        return queue.run(
          () =>
            request(
              url,
              AbortSignal.any([deadline, AbortSignal.timeout(5000)]),
              anon,
            ),
          deadline,
        );
      },
      (data) => nonemptyPage(path, data),
    );
  };
}
