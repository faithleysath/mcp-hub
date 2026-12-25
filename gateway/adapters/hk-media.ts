import { start } from "../usage";
import { boundedBody } from "../../shared/crypto";
import type { Env } from "../env";
import { Notice } from "../features/scribe";
import { Fault } from "../policy/dependencies";
import { ready, measured } from "../policy/files";
import { sign } from "../policy/sign";
export async function origin(
  env: Env,
  body: { tool: string; args: object },
  parent: AbortSignal,
) {
  const payload = JSON.stringify(body);
  const sent_bytes = new TextEncoder().encode(payload).length;
  const finish = await start(env, "hk_media", body.tool, "bytes");
  let usage: Parameters<typeof finish>[1] = { meta: { sent_bytes } };
  try {
    const r = await fetch("https://bili-origin.isok.dev/internal/media", {
      method: "POST",
      headers: {
        Authorization: "Basic " + btoa("gateway:" + env.BILIBILI_ORIGIN_KEY),
        "Content-Type": "application/json",
      },
      body: payload,
      redirect: "manual",
      signal: AbortSignal.any([parent, AbortSignal.timeout(55000)]),
    });
    if (!r.ok) {
      void r.body?.cancel();
      throw new Notice(
        r.status === 400
          ? "INVALID_ARGUMENTS"
          : r.status === 429
            ? "BUSY"
            : "MAINTENANCE",
        r.status === 400
          ? "Invalid arguments; check video, part, time and ranges"
          : r.status === 429
            ? "Media service busy; retry later"
            : "Media service under maintenance or unavailable; retry later",
        Number(r.headers.get("Retry-After") ?? NaN),
      );
    }
    const bytes = await boundedBody(r, 6 * 1048576);
    const units = sent_bytes + bytes.byteLength;
    usage = {
      units,
      usd: (0.012 * units) / 1024 ** 3,
      meta: { sent_bytes, received_bytes: bytes.byteLength },
    };
    const data = JSON.parse(new TextDecoder().decode(bytes));
    await finish("ok", usage);
    return data;
  } catch (e) {
    await finish("failed", usage);
    throw e;
  }
}
export async function privateTask(
  env: Env,
  tool: "audio_window" | "video_frames" | "video_overview",
  id: string,
  args: object,
  signal: AbortSignal,
) {
  const row = await ready(env, id);
  if (row.kind !== (tool === "audio_window" ? "audio" : "video"))
    throw new Fault();
  const url = await sign(env, row.object_key);
  return measured(env, "class_b", async () =>
    origin(
      env,
      { tool, args: { ...args, url, size_bytes: row.size_bytes } },
      signal,
    ),
  );
}
