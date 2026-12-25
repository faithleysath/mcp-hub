import type { Env } from "../env";
import type { Config } from "../../shared/policy";
import { Fault, guard } from "../policy/dependencies";
import { put } from "../policy/files";
import { imageMime } from "./files";
import { runAI } from "../policy/ai";

import { base64, type Media } from "../codemode/vault";
import { z } from "zod";
export async function describe(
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
      ...(c.models.vision.disableThinking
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
  if (d.describe_image) guard(env, c, "ai", c.models.vision.provider);
  if (d.transcribe) guard(env, c, "ai", c.models.transcription.provider);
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
