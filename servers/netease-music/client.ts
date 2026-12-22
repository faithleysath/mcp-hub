import { ToolFault } from "../../shared/mcp";
import { boundedBody, TooLarge } from "../../shared/crypto.ts";

export class Failure extends ToolFault {}
const paths = {
  search: "search/get",
  charts: "toplist",
  playlist: "v6/playlist/detail",
  songs: "song/detail",
  artist: "v1/artist/",
  album: "v1/album/",
  similarSongs: "discovery/simiSong",
  similarPlaylists: "discovery/simiPlaylist",
  lyrics: "song/lyric",
  comments: "v1/resource/comments/R_SO_4_",
} as const;

export function client(signal: AbortSignal) {
  return async (
    key: keyof typeof paths,
    params: Record<string, string | number>,
    suffix = "",
  ) => {
    if (suffix && !/^\d{1,20}$/.test(suffix)) throw new Failure("无效 ID");
    const url = new URL("https://music.163.com/api/" + paths[key] + suffix);
    for (const [k, v] of Object.entries(params))
      url.searchParams.set(k, String(v));
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal.throwIfAborted();
    signal.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(abort, 6000);
    try {
      const init: RequestInit & { credentials: "omit" } = {
        method: "GET",
        redirect: "manual",
        credentials: "omit",
        signal: controller.signal,
      };
      const r = await fetch(url.toString(), init);
      if (!r.ok) throw new Failure("网易云 HTTP " + r.status);
      const bytes = await boundedBody(r, 4 * 1024 * 1024);
      // 无损保留超过 JS 安全整数的十进制 ID。
      const data = JSON.parse(
        new TextDecoder().decode(bytes),
        (_key, value, ctx?: { source: string }) =>
          typeof value === "number" && !Number.isSafeInteger(value) && ctx
            ? ctx.source
            : value,
      );
      if (data?.code !== 200)
        throw new Failure(
          "网易云业务错误：" +
            (Number.isSafeInteger(data?.code) ? data.code : "无效响应"),
        );
      return data;
    } catch (e) {
      if (e instanceof Failure) throw e;
      if (e instanceof TooLarge) throw new Failure("网易云响应超过 4 MiB");
      throw new Failure(
        controller.signal.aborted ||
          (e instanceof Error && /^(Abort|Timeout)Error$/.test(e.name))
          ? "网易云请求超时"
          : "网易云请求失败或响应无效",
      );
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
    }
  };
}
export type Get = ReturnType<typeof client>;
