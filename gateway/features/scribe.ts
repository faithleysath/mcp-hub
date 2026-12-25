import { policy } from "../../shared/policy";
import { start } from "../usage";
import type { Env } from "../env";
import { z } from "zod";
import { boundedBody } from "../../shared/crypto";
import { failureCode, type FailureCode } from "../../shared/failure";

export class Notice extends Error {
  constructor(
    readonly code: FailureCode,
    message: string,
    readonly retry?: number,
    readonly retryable = !["INVALID_ARGUMENTS", "NOT_FOUND"].includes(code),
  ) {
    super(message);
  }
}
export type Segment = { start: number; end: number; text: string };

const response = z.object({
  text: z.string(),
  words: z.array(
    z.object({
      type: z.enum(["word", "spacing", "audio_event"]),
      text: z.string(),
      start: z.number().nullish(),
      end: z.number().nullish(),
    }),
  ),
});
export function segments(raw: unknown, offset: number, duration: number) {
  const data = response.parse(raw);
  const rows: Segment[] = [];
  let previousStart = 0;
  let start = 0,
    end = 0,
    text = "",
    space = "";
  const time = (t: number) =>
    Number((offset + Math.min(duration, t)).toFixed(2));
  function flush() {
    if (text)
      rows.push({ start: time(start), end: time(end), text: text.trim() });
    text = space = "";
  }
  for (const word of data.words) {
    if (word.type === "audio_event") continue;
    if (word.type === "spacing") {
      if (/^\s+$/.test(word.text)) space += word.text;
      continue;
    }
    if (!word.text.trim()) continue;
    const a = word.start,
      b = word.end;
    if (
      a == null ||
      b == null ||
      a < previousStart ||
      a < end - 0.05 ||
      b < a ||
      b > duration + 2
    )
      throw Error();
    if (
      text &&
      (a - end >= 0.8 ||
        b - start > 12 ||
        text.length + space.length + word.text.length > 100)
    )
      flush();
    if (!text) start = a;
    text += (text ? space : "") + word.text;
    previousStart = a;
    end = b;
    space = "";
    if (/[。！？!?\.…]["'”’」』]*$/u.test(text)) flush();
  }
  flush();
  if (!data.text.trim()) return [];
  if (
    !rows.length ||
    new TextEncoder().encode(JSON.stringify(rows)).length > 26000
  )
    throw Error();
  return rows;
}

function retryAfter(value: string | null) {
  if (!value) return;
  const seconds = /^\d+$/.test(value)
    ? Number(value)
    : Math.ceil((Date.parse(value) - Date.now()) / 1000);
  if (!Number.isNaN(seconds)) return Math.min(3600, Math.max(0, seconds));
}
export async function transcribe(
  apiKey: string,
  bytes: Uint8Array,
  language: string,
  terms: string[],
  offset: number,
  duration: number,
  parent: AbortSignal,
  env?: Env,
) {
  const body = new FormData();
  const model = policy.models.transcription;
  body.set("model_id", model.id);
  body.set(
    "file",
    new File([bytes.slice().buffer], "chunk.mp3", { type: "audio/mpeg" }),
  );
  body.set("timestamps_granularity", "word");
  body.set("diarize", "false");
  body.set("tag_audio_events", "false");
  if (language !== "auto") body.set("language_code", language);
  for (const term of terms) body.append("keyterms", term);
  const signal = AbortSignal.any([parent, AbortSignal.timeout(45000)]);
  signal.throwIfAborted();
  const finish = await start(env, model.provider, model.id, "seconds");
  let r: Response;
  let raw;
  try {
    r = await fetch("https://api.elevenlabs.io/v1/speech-to-text", {
      method: "POST",
      headers: { "xi-api-key": apiKey },
      body,
      signal,
      redirect: "manual",
    });
    const payload = await boundedBody(r, 2 * 1024 * 1024);
    try {
      raw = JSON.parse(new TextDecoder().decode(payload));
    } catch {
      raw = null;
    }
  } catch {
    env?.trace?.onUnknownSpeech?.();
    await finish("unknown", { meta: { submitted_seconds: duration } });
    throw new Notice(
      "INTERRUPTED",
      "Speech request outcome unknown",
      undefined,
      false,
    );
  }
  // Reference estimate: $0.40/hour plus 25% for keyterms, not an invoice.
  await finish(r.status === 200 ? "ok" : "failed", {
    request: r.headers.get("request-id"),
    units: r.status === 200 ? duration : undefined,
    usd:
      r.status === 200
        ? (duration * (terms.length ? 0.5 : 0.4)) / 3600
        : undefined,
    meta: { submitted_seconds: duration, keyterms: terms.length },
  });
  if (r.status !== 200) {
    const status = r.status;
    const code =
      status === 402
        ? "TOOL_UNAVAILABLE"
        : status === 429 && raw?.detail?.code === "concurrent_limit_exceeded"
          ? "BUSY"
          : failureCode(status);
    throw new Notice(
      code,
      "Speech recognition request failed",
      status === 429 ? retryAfter(r.headers.get("Retry-After")) : undefined,
      status === 429 || status >= 500,
    );
  }
  try {
    return segments(raw, offset, duration);
  } catch {
    throw new Notice("INVALID_RESPONSE", "Invalid speech recognition response");
  }
}
