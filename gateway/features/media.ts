import { makeFreshness } from "../../shared/contracts";
import { toolFailure, type FailureCode } from "../../shared/failure";
import { z } from "zod";
import { mediaVideo } from "../adapters/bilibili";
import { ToolFault } from "../../shared/mcp";
import { mediaOutputs, mediaInputs } from "../../shared/media";
import { models, runAI } from "../policy/ai";
import { media } from "../../shared/policy";
import { boundedBody } from "../../shared/crypto";
import type { Env } from "../env";
import { Bill, Limited } from "../policy/credits";
import { Meter, ask, lookup } from "../policy/inference";
class Notice extends Error {
  constructor(
    readonly code: FailureCode,
    message: string,
    readonly retry?: number,
  ) {
    super(message);
  }
}
async function origin(
  env: Env,
  body: object,
  parent: AbortSignal,
  audio = false,
) {
  const r = await fetch(
    "https://bili-origin.isok.dev/internal/" + (audio ? "audio" : "media"),
    {
      method: "POST",
      headers: {
        Authorization: "Basic " + btoa("gateway:" + env.BILIBILI_ORIGIN_KEY),
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      redirect: "manual",
      signal: AbortSignal.any([parent, AbortSignal.timeout(22000)]),
    },
  );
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
  if (audio && r.headers.get("Content-Type") !== "audio/mpeg") throw Error();
  return boundedBody(r, audio ? 1048576 : 512 * 1024);
}
const json = (b: Uint8Array) => JSON.parse(new TextDecoder().decode(b));

const transcriptReply = z.discriminatedUnion("source", [
  mediaOutputs.transcript.omit({ freshness: true }).extend({
    source: z.literal("subtitle"),
    cached: z.boolean(),
    fetched_at: z.iso.datetime(),
  }),
  z.object({
    source: z.literal("asr"),
    video: z.string(),

    part: z.int().positive(),
    cid: z.string(),
    language: z.string(),
    start: z.number(),
    end: z.number(),
  }),
]);
type Meta = Extract<z.infer<typeof transcriptReply>, { source: "asr" }>;
type Segment = { start: number; end: number; text: string };
export function blocks({ start, end }: Omit<Meta, "source">) {
  const offsets = [Math.floor(start / 60) * 60];
  if (end > offsets[0] + 60) offsets.push(offsets[0] + 60);
  return offsets;
}

async function infer(
  env: Env,
  m: Meta,
  offset: number,
  key: string,
  meter: Meter,
  signal: AbortSignal,
) {
  const slot = await meter.start(key, media.asr.perMinute, true);
  if (slot?.hit)
    return {
      segments: slot.hit.value as Segment[],
      seconds: 0,
      expires: slot.hit.expires,
    };
  if (slot?.busy) throw new Notice("BUSY", "Transcription busy; retry later");
  if (!slot?.token)
    throw new Notice("BUDGET_EXHAUSTED", "AI quota exhausted; retry later");
  let sent = false,
    value: Segment[] | undefined;
  try {
    const bytes = await origin(
      env,
      { video: m.video, part: m.part, start: offset },
      signal,
      true,
    );
    if (!bytes.length || !env.AI) throw Error();
    let binary = "";
    for (let i = 0; i < bytes.length; i += 8192)
      binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    signal.throwIfAborted();
    sent = true;
    const output: any = await runAI(
      env,
      models.asr,
      { audio: btoa(binary), language: m.language, vad_filter: true },
      { signal: AbortSignal.any([signal, AbortSignal.timeout(45000)]) },
    );
    const segments: Segment[] = output.segments
      .map((s: any) => ({
        start: offset + Math.max(0, +s.start),
        end: offset + Math.min(60, +s.end),
        text: String(s.text).trim(),
      }))
      .filter((s: Segment) => s.text && s.end > s.start);
    const data = JSON.stringify(segments);
    if (new TextEncoder().encode(data).length > 26000) throw Error();

    if (!segments.length) throw Error();
    const duration = Number(output.transcription_info?.duration);
    value = segments;
    return {
      segments,
      expires: undefined,
      seconds:
        Number.isFinite(duration) && duration > 0 ? Math.min(60, duration) : 60,
    };
  } finally {
    await ask(env, "finish", { token: slot.token, sent, value });
  }
}
export async function mediaCall(
  env: Env,
  id: number | string,
  tool: keyof typeof mediaOutputs,
  args: unknown,
  bill: Bill,
  signal: AbortSignal,
) {
  const p = bill.config.prices;
  let meter: Meter | undefined,
    actual = 0;
  const reserve = async (n: number) => {
    meter = new Meter(env, bill, "bilibili.get_" + tool, n);
    await meter.reserve();
  };
  try {
    const parsed = z.strictObject(mediaInputs[tool]).safeParse(args);
    if (!parsed.success)
      throw new Notice("INVALID_ARGUMENTS", "Check video, part and time range");
    const request = {
      ...parsed.data,
      ...(await mediaVideo(parsed.data.video, parsed.data.part, signal)),
    };
    const transcript = tool === "transcript";
    await reserve(
      transcript
        ? Math.min(p.subtitle, p.asrHit, p.asrBase)
        : tool === "overview"
          ? Math.max(p.overview, p.overviewHit)
          : Math.max(p.frames, p.preview),
    );
    const reply = json(await origin(env, { tool, args: request }, signal));
    if (reply.code === "NOT_FOUND")
      throw new Notice(
        "NOT_FOUND",
        reply.window_empty
          ? 'No subtitles in this window; use source="asr" to transcribe speech'
          : "No public subtitles in this language",
      );
    let data = transcript ? reply : reply.structuredContent;
    let freshness =
      tool === "overview"
        ? makeFreshness(
            data.coverage.complete ? 21600 : 0,
            reply.cached,
            reply.fetched_at,
          )
        : makeFreshness(0);
    let price =
      tool === "overview"
        ? reply.cached
          ? p.overviewHit
          : p.overview
        : tool === "frames"
          ? data.source === "dash"
            ? p.frames
            : p.preview
          : p.subtitle;
    if (transcript) {
      const m = transcriptReply.parse(reply);
      if (m.source === "subtitle") {
        const { cached, fetched_at, ...subtitle } = m;
        data = subtitle;
        freshness = makeFreshness(1800, cached, fetched_at);
        if (p.subtitle !== Math.min(p.subtitle, p.asrHit, p.asrBase)) {
          await meter!.settle(0);
          meter = undefined;
          await reserve(p.subtitle);
        }
      } else {
        if ("source" in request && request.source === "subtitle")
          throw new Notice("NOT_FOUND", "No public subtitles");
        const offsets = blocks(m);
        const keys = offsets.map((o) =>
          [models.asr, "bili", "v2", m.cid, m.language, o / 60].join(":"),
        );
        const hits = new Map(
          (await lookup<Segment[]>(env, keys, true)).map((h) => [h.key, h]),
        );
        const missing = keys.length - hits.size;
        const max = missing
          ? Math.max(p.asrHit, p.asrBase + missing * p.minute)
          : p.asrHit;
        if (max !== Math.min(p.subtitle, p.asrHit, p.asrBase)) {
          await meter!.settle(0);
          meter = undefined;
          await reserve(max);
        }
        if (missing > 1) meter!.batchEstimate = missing * media.asr.perMinute;
        const segments: Segment[] = [];
        let fetched = Infinity;
        let seconds = 0,
          charged_minutes = 0;
        for (const [i, key] of keys.entries()) {
          const hit = hits.get(key);
          if (hit) {
            segments.push(...hit.value);
            fetched = Math.min(fetched, hit.expires - 86400000);
            continue;
          }
          const block = await infer(env, m, offsets[i], key, meter!, signal);
          segments.push(...block.segments);
          if (block.expires)
            fetched = Math.min(fetched, block.expires - 86400000);
          seconds += block.seconds;
          if (block.seconds) charged_minutes++;
        }
        data = {
          source: "asr",
          language: m.language,
          start: m.start,
          end: m.end,
          segments: segments.filter((s) => s.end > m.start && s.start < m.end),

          charged_minutes,
        };
        freshness = makeFreshness(
          86400,
          !charged_minutes,
          new Date(
            Number.isFinite(fetched) ? fetched : Date.now(),
          ).toISOString(),
        );
        if (!data.segments.length)
          throw new Notice(
            "NOT_FOUND",
            "Speech not found; try another segment",
          );
        price = seconds
          ? p.asrBase + Math.ceil((seconds * p.minute) / 60)
          : p.asrHit;
      }
    }
    const structuredContent = mediaOutputs[tool].parse({
      ...data,
      freshness,
    });
    const result = {
      structuredContent,
      content: [
        { type: "text", text: JSON.stringify(structuredContent) },
        ...(transcript
          ? []
          : reply.content.filter(
              (block: { type: string }) => block.type === "image",
            )),
      ],
    };
    const res = Response.json(
      { jsonrpc: "2.0", id, result },
      { headers: { "X-MCP-Outcome": "ok" } },
    );
    await boundedBody(
      res.clone(),
      1024 * (transcript ? 128 : tool === "overview" ? 160 : 384),
    );
    actual = price;
    return res;
  } catch (e) {
    if (e instanceof Limited) throw e;
    return Response.json(
      {
        jsonrpc: "2.0",
        id,
        result: {
          isError: true,
          content: [
            {
              type: "text",
              text: JSON.stringify(
                e instanceof ToolFault
                  ? toolFailure("INVALID_ARGUMENTS", e.message, false)
                  : e instanceof Notice
                    ? toolFailure(
                        e.code,
                        e.message,
                        !["NOT_FOUND", "INVALID_ARGUMENTS"].includes(e.code),
                        e.retry,
                      )
                    : toolFailure(
                        "REQUEST_FAILED",
                        "Media service unavailable; retry later",
                        true,
                      ),
              ),
            },
          ],
        },
      },
      { headers: { "X-MCP-Outcome": "tool_error" } },
    );
  } finally {
    await (meter as Meter | undefined)?.settle(actual);
  }
}
