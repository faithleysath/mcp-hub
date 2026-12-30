import { boundedBody } from "../../../shared/crypto";
import { MusicError } from "../errors";

export async function sendObject(
  { objectKey, token }: Record<string, unknown>,
  bytes: Uint8Array<ArrayBuffer>,
  mime: string,
  signal: AbortSignal,
  md5?: string,
) {
  if (
    typeof objectKey !== "string" ||
    !objectKey ||
    objectKey === "." ||
    objectKey === ".." ||
    typeof token !== "string" ||
    !token
  )
    throw new MusicError("INVALID_RESPONSE");
  // NOS discovery may advertise HTTP. Pin HTTPS origins and never forward session headers.
  const base = md5
    ? "https://nosup-jd1.127.net/jd-musicrep-privatecloud-audio-public/"
    : "https://nosup-hz1.127.net/yyimgs/";
  const reply = await fetch(
    base +
      encodeURIComponent(objectKey) +
      "?offset=0&complete=true&version=1.0",
    {
      method: "POST",
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
      headers: {
        "x-nos-token": token,
        "Content-Type": mime,
        ...(md5 ? { "Content-MD5": md5 } : {}),
      },
      body: bytes,
    },
  );
  if (!reply.ok) {
    await reply.body?.cancel();
    throw new MusicError("UPSTREAM_REJECTED", reply.status);
  }
  const body = await boundedBody(reply, 8192);
  try {
    const { offset, callbackRetMsg } = JSON.parse(
      new TextDecoder().decode(body),
    );
    if (Number(offset) === bytes.length) {
      if (md5) return;
      if (
        typeof callbackRetMsg === "string" &&
        callbackRetMsg.length <= 4096 &&
        JSON.parse(atob(callbackRetMsg))?.code === 200
      )
        return;
    }
  } catch {
    // Malformed NOS acknowledgements must never reach the binding request.
  }
  throw new MusicError("INVALID_RESPONSE");
}
