import { Fault, LocalRejection } from "../../shared/failure";
import { origin } from "../account/identity";
import { inferMime, mime, name } from "../../shared/files";

const protectedDomains = [
  "localhost",
  "local",
  "internal",
  "lan",
  "home",
  "corp",
  "localdomain",
  "arpa",
  "invalid",
  "test",
  "example",
  "onion",
  "isok.dev",
  "workers.dev",
  "r2.cloudflarestorage.com",
  "metadata.goog",
  "metadata.google.internal",
  "metadata.azure.com",
  "metadata.tencentyun.com",
  "metadata.aliyun.com",
  new URL(origin).hostname,
];
export function publicUrl(raw: string, download: string, base?: URL) {
  const invalid = base ? new Fault("INVALID_RESPONSE") : new LocalRejection();
  if (
    !raw ||
    raw.length > 2048 ||
    /[\p{Cc}\\]/u.test(raw) ||
    raw !== raw.trim() ||
    (!base && !/^https:\/\//i.test(raw)) ||
    /^(?:https:)?\/\/[^/?#]*@/i.test(raw)
  )
    throw invalid;
  let url: URL;
  try {
    url = new URL(raw, base);
  } catch {
    throw invalid;
  }
  const host = url.hostname;
  if (
    url.href.length > 2048 ||
    url.protocol !== "https:" ||
    url.port ||
    url.username ||
    url.password ||
    host.length > 253 ||
    !host.includes(".") ||
    /^\d+(\.\d+){3}$/.test(host) ||
    host
      .split(".")
      .some(
        (label) => !/^([a-z0-9]|[a-z0-9][a-z0-9-]{0,61}[a-z0-9])$/.test(label),
      ) ||
    [...protectedDomains, new URL(download).hostname].some(
      (domain) => host === domain || host.endsWith("." + domain),
    )
  )
    throw invalid;
  url.hash = "";
  return url;
}
export async function publicBody(
  url: URL,
  download: string,
  signal: AbortSignal,
) {
  for (let hop = 0; ; hop++) {
    signal.throwIfAborted();
    const response = await fetch(url, {
      method: "GET",
      redirect: "manual",
      headers: new Headers({
        "User-Agent": "mcp-hub-files/1.0",
        "Accept-Encoding": "identity",
      }),
      signal,
    });
    const { status, headers, body } = response;
    if (
      status === 200 &&
      body &&
      (headers.get("content-encoding") ?? "identity").toLowerCase() ===
        "identity" &&
      !signal.aborted
    )
      return { reader: body.getReader(), headers };
    await body?.cancel().catch(() => {});
    signal.throwIfAborted();
    if ([301, 302, 303, 307, 308].includes(status) && hop < 3) {
      url = publicUrl(headers.get("location") ?? "", download, url);
      continue;
    }
    throw new Fault(
      status === 404 || status === 410
        ? "NOT_FOUND"
        : status === 429
          ? "RATE_LIMITED"
          : status === 200 || status === 206
            ? "INVALID_RESPONSE"
            : "REQUEST_FAILED",
    );
  }
}
export type FetchInput = {
  url: string;
  name?: string | undefined;
  mime_type?: string | undefined;
  ttl_sec?: number | undefined;
};
const extensions: Record<string, string> = {
  "application/pdf": "pdf",
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};
function dispositionName(header: string | null) {
  if (!header || header.length > 4096) return;
  const params =
    /;\s*([^\s=;]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;\s"]+))\s*(?=;|$)/gy;
  let pos = header.indexOf(";");
  if (pos < 0) return;
  let simple: string | undefined, extended: string | undefined;
  while (pos < header.length) {
    params.lastIndex = pos;
    const part = params.exec(header);
    if (!part) return;
    pos = params.lastIndex;
    const key = part[1]!.toLowerCase();
    if (key === "filename*") {
      const encoded = /^utf-8'[a-z0-9-]*'([a-z0-9!#$&+.^_|~%\-]+)$/i.exec(
        part[3] ?? "",
      );
      if (!encoded || extended !== undefined) return;
      try {
        extended = decodeURIComponent(encoded[1]!);
      } catch {
        return;
      }
    } else if (key === "filename") {
      if (simple !== undefined) return;
      simple = part[2]?.replace(/\\"/g, '"') ?? part[3];
    }
  }
  return name.safeParse(extended ?? simple).data;
}
export function fileDetails(
  input: FetchInput,
  headers: Headers,
  head: Uint8Array,
) {
  const binary = "application/octet-stream";
  const magic = inferMime("", head);
  if (magic !== binary && input.mime_type && input.mime_type !== magic)
    throw new Fault();
  const header = mime.safeParse(
    headers.get("content-type")?.split(";")[0]?.trim().toLowerCase(),
  );
  const type =
    magic !== binary
      ? magic
      : (input.mime_type ??
        (header.success && header.data !== binary
          ? header.data
          : inferMime(input.name ?? "", head)));
  return {
    name:
      input.name ??
      dispositionName(headers.get("content-disposition")) ??
      "download." + (extensions[type] ?? "bin"),
    type,
  };
}
