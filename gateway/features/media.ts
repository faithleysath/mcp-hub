import type { Env } from "../env";
import type { Media } from "../codemode/vault";
import { Fault, guard } from "../policy/dependencies";
import { policy } from "../../shared/policy";
import { makeFreshness } from "../../shared/contracts";
import { mediaVideo } from "../adapters/bilibili";
import { origin, privateTask } from "../adapters/hk-media";
import { Notice, transcribe } from "./scribe";
import { acquire } from "../policy/cache";
import { prepareUpload, complete, issue } from "../policy/files";
import { imageMime } from "./files";
import { deliveryGuard, deliver } from "./delivery";
import { z } from "zod";
export async function speech(env: Env, a: any, signal: AbortSignal) {
  const lease = await acquire(env.DB, "asr", 125000);
  try {
    const result = await privateTask(
      env,
      "audio_window",
      a.file_id,
      { start_sec: a.start_sec, duration_sec: a.duration_sec },
      signal,
    );
    const duration = Math.min(
      a.duration_sec,
      Math.ceil(result.duration - a.start_sec),
    );
    if (!(duration > 0)) throw new Fault();
    const segments = await transcribe(
      env.ELEVENLABS_API_KEY!,
      Uint8Array.from(atob(result.data), (v) => v.charCodeAt(0)),
      a.language ?? "auto",
      a.keyterms ?? [],
      a.start_sec,
      duration,
      signal,
      env,
    );
    const next = a.start_sec + a.duration_sec;
    return { segments, next_offset_sec: next < result.duration ? next : null };
  } finally {
    await lease.release();
  }
}
export function collect(reply: any, images: Media[]) {
  for (const b of reply.content ?? [])
    if (b.type === "image") {
      const block = z
        .strictObject({
          type: z.literal("image"),
          mimeType: z.literal("image/jpeg"),
          data: z.string().min(1),
        })
        .parse(b);
      const bytes = Uint8Array.from(atob(block.data), (v) => v.charCodeAt(0));
      if (imageMime(bytes) !== block.mimeType)
        throw new Fault("INVALID_RESPONSE");
      images.push({ bytes, mime: block.mimeType });
    }
}
export async function bili(
  env: Env,
  tool: string,
  a: any,
  images: Media[],
  signal: AbortSignal,
) {
  const c = policy,
    { delivery: d = {}, ...input } = a;
  guard(env, c, "bilibili", "hk_media");
  deliveryGuard(env, c, d);
  const clip = tool.endsWith("_clip");
  if (clip) guard(env, c, "files", "r2");
  if (
    d.frame_timestamps?.some((n: number) => n >= a.duration_sec) ||
    (a.include_images === false && (d.describe_image || d.save_to_files))
  )
    throw new Fault();
  const args = { ...input, ...(await mediaVideo(a.video, a.part, signal)) };
  if (!clip) {
    const reply = await origin(env, { tool, args }, signal);
    if (reply.code === "NOT_FOUND") throw new Fault("NOT_FOUND");
    const { cached, fetched_at, ...fields } = reply;
    if (tool === "subtitles")
      return { ...fields, freshness: makeFreshness(1800, cached, fetched_at) };
    collect(reply, images);
    const data = reply.structuredContent;
    return {
      ...data,
      ...(await deliver(env, c, d, images, "bilibili", signal)),
      freshness: makeFreshness(
        data.coverage?.complete ? 21600 : 0,
        cached,
        fetched_at,
      ),
    };
  }
  const audio = tool === "audio_clip";
  signal.throwIfAborted();
  const upload = await prepareUpload(
    env,
    {
      name: "clip." + (audio ? "mp3" : "mp4"),
      mime_type: audio ? "audio/mpeg" : "video/mp4",
      size_bytes: audio ? 4 * 1048576 : 100 * 1048576,
      ttl_sec: d.file_ttl_sec ?? c.file_ttl_sec,
    },
    "bilibili",
  );
  const reply = await origin(
    env,
    { tool, args: { ...args, url: upload.upload_url } },
    signal,
  );
  const { file } = await complete(
    env,
    upload.file_id,
    z.int().positive().parse(reply.size_bytes),
    signal,
  );
  const result: Record<string, unknown> = {
    file,
    link: await issue(env, file.file_id, 900, undefined, signal),
  };
  try {
    if (d.transcribe)
      result.transcription = await speech(
        env,
        { ...a, file_id: file.file_id, start_sec: 0, language: d.language },
        signal,
      );
    if (d.include_overview) {
      const o = await privateTask(
        env,
        "video_overview",
        file.file_id,
        { frames: 8 },
        signal,
      );
      collect(o, images);
      result.overview = o.structuredContent;
    }
    if (d.frame_timestamps) {
      const f = await privateTask(
        env,
        "video_frames",
        file.file_id,
        { timestamps: d.frame_timestamps },
        signal,
      );
      collect(f, images);
      result.timestamps = f.structuredContent.timestamps;
    }
    Object.assign(result, await deliver(env, c, d, images, "bilibili", signal));
  } catch (e) {
    result.processing_error =
      e instanceof Notice ? e.code : "Processing failed";
  }
  return result;
}
