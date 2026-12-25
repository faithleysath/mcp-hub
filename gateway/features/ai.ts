import type { Env } from "../env";
import type { Media } from "../codemode/vault";
import { Fault, guard } from "../policy/dependencies";
import { policy } from "../../shared/policy";
import { ready, readBytes } from "../policy/files";
import { privateTask } from "../adapters/hk-media";
import { runAI } from "../policy/ai";
import { summarize } from "./digest";
import { speech, collect } from "./media";
import { describe, deliver, deliveryGuard } from "./delivery";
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
  switch (tool) {
    case "list_models":
      return {
        models: Object.values(c.models).flatMap(
          ({ task, id: model, provider }) => {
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
          },
        ),
      };
    case "transcribe_audio": {
      guard(env, c, "hk_media", c.models.transcription.provider);
      return speech(env, a, signal);
    }
    case "extract_frames":
    case "inspect_video": {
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
    case "summarize_text": {
      guard(env, c, c.models.summary.provider);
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
    case "describe_image": {
      guard(env, c, c.models.vision.provider);
      if (a.media_handle && !env.media) throw new Fault();
      const bytes = a.media_handle
        ? env.media!.bytes
        : await readBytes(env, await ready(env, a.file_id), 4194304);
      return { description: await describe(env, c, bytes, a.prompt, signal) };
    }
    case "embed_texts": {
      guard(env, c, c.models.embedding.provider);
      const v = await runAI(
        env,
        c.models.embedding,
        { text: a.texts },
        { signal },
      );
      if (v.data?.length !== a.texts.length)
        throw new Fault("INVALID_RESPONSE");
      return { vectors: v.data };
    }
    case "rerank_texts": {
      guard(env, c, c.models.rerank.provider);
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
        results: ranked.response.map((v: any) => ({
          index: v.id,
          score: v.score,
        })),
      };
    }
    default:
      throw new Fault("TOOL_NOT_ALLOWED");
  }
}
