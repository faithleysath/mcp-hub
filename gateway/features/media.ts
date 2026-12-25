import { start } from "../usage";
import { makeFreshness } from "../../shared/contracts";
import { boundedBody } from "../../shared/crypto";
import type { Env } from "../env";
import { mediaVideo } from "../adapters/bilibili";
import { Notice, transcribe } from "./scribe";
import { acquire } from "../policy/cache";
import { Fault, guard } from "../policy/dependencies";
import { policy, type Config } from "../../shared/policy";
import { sign } from "../policy/sign";
import {
  ready,
  readBytes,
  prepareUpload,
  complete,
  put,
  issue,
  measured,
} from "../policy/files";
import { imageMime } from "./files";
import { runAI } from "../policy/ai";
import { summarize } from "./digest";
import { base64, type Media } from "../codemode/vault";
import { z } from "zod";
async function origin(env: Env, body: object, parent: AbortSignal) {
  const sent_bytes = new TextEncoder().encode(JSON.stringify(body)).length;
  const finish = await start(
    env,
    "hk_media",
    (body as { tool: string }).tool,
    "bytes",
  );
  try {
    const r = await fetch("https://bili-origin.isok.dev/internal/media", {
      method: "POST",
      headers: {
        Authorization: "Basic " + btoa("gateway:" + env.BILIBILI_ORIGIN_KEY),
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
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
    await finish("ok", {
      units: sent_bytes + bytes.byteLength,
      usd: (0.012 * (sent_bytes + bytes.byteLength)) / 1024 ** 3,
      meta: { sent_bytes, received_bytes: bytes.byteLength },
    });
    return bytes;
  } catch (e) {
    await finish("failed", { meta: { sent_bytes } });
    throw e;
  }
}
const json = (b: Uint8Array) => JSON.parse(new TextDecoder().decode(b));
async function describe(
  env: Env,
  c: Config,
  bytes: Uint8Array,
  prompt: string | undefined,
  signal: AbortSignal,
) {
  if (bytes.length > 4194304) throw new Fault("LIMIT_EXCEEDED");
  const url = "data:" + imageMime(bytes) + ";base64," + base64(bytes);
  const result = await runAI(
    env,
    c.models.vision,
    {
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: prompt ?? "Describe this image." },
            { type: "image_url", image_url: { url } },
          ],
        },
      ],
      ...(c.models.vision.startsWith("@cf/google/")
        ? { chat_template_kwargs: { enable_thinking: false } }
        : {}),
      max_tokens: 800,
    },
    { signal },
  );
  return z
    .string()
    .trim()
    .min(1)
    .parse(result.response ?? result.choices?.[0]?.message?.content);
}
export function deliveryGuard(env: Env, c: Config, d: any = {}) {
  if (d.save_to_files) guard(env, c, "files", "r2");
  if (d.describe_image) guard(env, c, "ai", "workers_ai");
  if (d.transcribe) guard(env, c, "ai", "elevenlabs");
}
export async function deliver(
  env: Env,
  c: Config,
  d: any = {},
  images: Media[],
  source: string,
  signal: AbortSignal,
) {
  if (!d.save_to_files && !d.describe_image) return {};
  const saved_files = [],
    descriptions = [];
  try {
    for (const image of images) {
      signal.throwIfAborted();
      const { bytes, mime } = image;
      if (d.save_to_files)
        saved_files.push(
          await put(
            env,
            source + "-" + (saved_files.length + 1) + "." + mime.split("/")[1],
            mime,
            bytes,
            bytes.length,
            d.file_ttl_sec ?? c.file_ttl_sec,
            source,
            signal,
          ),
        );
    }
    if (d.describe_image)
      for (const b of images)
        descriptions.push(
          await describe(env, c, b.bytes, d.describe_prompt, signal),
        );
    return {
      ...(d.save_to_files ? { saved_files } : {}),
      ...(d.describe_image ? { descriptions } : {}),
    };
  } catch (e) {
    if (!saved_files.length) throw e;
    return { saved_files, processing_error: "Image processing failed" };
  }
}
async function privateTask(
  env: Env,
  tool: string,
  id: string,
  args: object,
  signal: AbortSignal,
) {
  const row = await ready(env, id);
  if (row.kind !== (tool === "audio_window" ? "audio" : "video"))
    throw new Fault();
  const url = await sign(env, row.object_key);
  return measured(env, "class_b", async () =>
    json(
      await origin(
        env,
        { tool, args: { ...args, url, size_bytes: row.size_bytes } },
        signal,
      ),
    ),
  );
}
async function speech(env: Env, a: any, signal: AbortSignal) {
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
function collect(reply: any, images: Media[]) {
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
    const reply = json(await origin(env, { tool, args }, signal));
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
  const reply = json(
    await origin(
      env,
      { tool, args: { ...args, url: upload.upload_url } },
      signal,
    ),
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
export async function ai(
  env: Env,
  tool: string,
  a: any,
  images: Media[],
  signal: AbortSignal,
) {
  const c = policy;
  guard(env, c, "ai");
  deliveryGuard(env, c, a.delivery);
  if (a.file_id) guard(env, c, "files", "r2");
  if (tool === "list_models")
    return {
      models: Object.entries(c.models).flatMap(([task, model]) => {
        const provider = task === "transcription" ? "elevenlabs" : "workers_ai";
        try {
          guard(env, c, provider);
          if (task === "transcription") {
            guard(env, c, "files", "r2", "hk_media");
            if (
              !env.R2_ACCOUNT_ID ||
              !env.R2_ACCESS_KEY_ID ||
              !env.R2_SECRET_ACCESS_KEY
            )
              return [];
          }
          return [{ task, model, provider }];
        } catch {
          return [];
        }
      }),
    };
  if (tool === "transcribe_audio") {
    guard(env, c, "hk_media", "elevenlabs");
    return speech(env, a, signal);
  }
  if (tool === "extract_frames" || tool === "inspect_video") {
    guard(env, c, "hk_media");
    const { file_id, delivery, ...args } = a;
    const reply = await privateTask(
      env,
      tool === "extract_frames" ? "video_frames" : "video_overview",
      file_id,
      args,
      signal,
    );
    collect(reply, images);
    return {
      ...reply.structuredContent,
      ...(await deliver(env, c, delivery, images, "ai", signal)),
    };
  }
  guard(env, c, "workers_ai");
  if (tool === "summarize_text") {
    let text = a.text;
    if (a.file_id) {
      const row = await ready(env, a.file_id);
      if (row.kind !== "text") throw new Fault();
      text = new TextDecoder("utf-8", { fatal: true }).decode(
        await readBytes(env, row, 480000),
      );
      if ([...text].length > 120000) throw new Fault("LIMIT_EXCEEDED");
    } else if (new TextEncoder().encode(text).length > 49152)
      throw new Fault("LIMIT_EXCEEDED");
    return summarize(env, c.models.summary, text, a.mode, signal);
  }
  if (tool === "describe_image") {
    if (a.media_handle && !env.media) throw new Fault();
    const bytes = a.media_handle
      ? env.media!.bytes
      : await readBytes(env, await ready(env, a.file_id), 4194304);
    return { description: await describe(env, c, bytes, a.prompt, signal) };
  }
  if (tool === "embed_texts") {
    const v = await runAI(
      env,
      c.models.embedding,
      { text: a.texts },
      { signal },
    );
    if (v.data?.length !== a.texts.length) throw new Fault("INVALID_RESPONSE");
    return { vectors: v.data };
  }
  const ranked = await runAI(
    env,
    c.models.rerank,
    {
      query: a.query,
      contexts: a.documents.map((text: string) => ({ text })),
      top_k: a.documents.length,
    },
    { signal },
  );
  return {
    results: ranked.response.map((v: any) => ({ index: v.id, score: v.score })),
  };
}
