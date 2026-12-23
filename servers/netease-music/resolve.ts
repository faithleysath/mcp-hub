import { ToolFault } from "../../shared/mcp";
const invalid = () => new ToolFault("Invalid input; provide an official NetEase Music share link");
function checked(raw: string, base?: URL) {
  let url: URL;
  try {
    url = new URL(raw, base);
  } catch {
    throw invalid();
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.port ||
    url.username ||
    url.password ||
    !["music.163.com", "y.music.163.com", "163cn.tv"].includes(url.hostname)
  )
    throw invalid();
  url.protocol = "https:";
  return url;
}
export async function resolveLink(input: string) {
  const raw = input.match(/https?:\/\/[^\s，。！？、；“”‘’<>【】）)]+/i)?.[0];
  if (!raw) throw invalid();
  let url = checked(raw);
  for (let hop = 0; url.hostname === "163cn.tv"; hop++) {
    if (hop >= 3 || !/^\/[a-z0-9_-]{1,64}\/?$/i.test(url.pathname))
      throw invalid();
    url.search = "";
    url.hash = "";
    const r = await fetch(url.href, {
      redirect: "manual",
      signal: AbortSignal.timeout(3000),
    });
    const location = r.headers.get("location");
    void r.body?.cancel().catch(() => {});
    if (r.status < 300 || r.status >= 400 || !location) throw invalid();
    url = checked(location, url);
  }
  if (url.hash.startsWith("#/")) url = checked(url.hash.slice(1), url);
  const match = url.pathname.match(
    /^\/(?:m\/|m\/share\/|share\/)?(song|album|artist|playlist|mv|program|djradio|radio|video|user\/home)(?:\/(\w+))?\/?$/,
  );
  const id = match?.[2] ?? url.searchParams.get("id");
  if (
    !match ||
    !id ||
    !(match[1] === "video" ? /^[\da-f]{32}$/i : /^\d{1,24}$/).test(id)
  )
    throw invalid();
  const type = match[1];
  return {
    type:
      type === "user/home"
        ? "user"
        : ["djradio", "radio"].includes(type)
          ? "podcast"
          : type,
    id,
    url: "https://music.163.com/" + type + "?id=" + id,
  };
}
