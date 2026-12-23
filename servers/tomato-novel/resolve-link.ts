import { ToolError } from "./normalize";

export const bookIdPattern = /^\d{6,24}$/;

export async function resolveLink(input: string) {
  let fetching=false;
  try {
    const link = input.match(/https?:\/\/[^\s<>"'，。！？；、“”‘’【】）)》]+/i)?.[0];
    let url = new URL(link ?? input);
    for (let hop = 0; hop <= 3; hop++) {
      if (url.protocol !== "https:" || url.port || url.username || url.password)
        break;
      // Exact hosts exclude IP literals and subdomains. Only short paths go on the wire.
      const direct = url.hostname === "fanqienovel.com";
      if (!direct && url.hostname !== "changdunovel.com") break;
      if (direct || hop > 0) {
        const book_id =
          /^\/page\/(\d{6,24})\/?$/.exec(url.pathname)?.[1] ??
          url.searchParams.get("book_id");
        if (book_id && bookIdPattern.test(book_id))
          return { kind: "book", book_id };
      }
      if (direct || hop === 3 || !/^\/t\/[\w-]+\/?$/.test(url.pathname)) break;
      url.search = url.hash = "";
      fetching=true;
      const response = await fetch(url.href, {
        redirect: "manual",
        signal: AbortSignal.timeout(5_000),
      });
      await response.body?.cancel();
      if(response.status===429)throw new ToolError("rate_limited","Rate limited","Retry later",true);if(response.status>=500)throw Error();
      fetching=false;
      const location = response.headers.get("Location");
      if (!location || ![301, 302, 303, 307, 308].includes(response.status))
        break;
      url = new URL(location, url);
    }
  } catch (e) {
    if(e instanceof ToolError)throw e;
    if(fetching)throw new ToolError("upstream_error","Short link temporarily unavailable","Retry later",true);
    // URL and fetch exceptions can include the entire private share URL.
  }
  throw new ToolError(
    "invalid_link",
    "Invalid book link",
    "Provide a Fanqie HTTPS book page or a valid short share link",
  );
}
