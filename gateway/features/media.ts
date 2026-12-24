import { makeFreshness } from "../../shared/contracts";
import { toolFailure } from "../../shared/failure";
import { z } from "zod";
import { mediaVideo, cachedVideo } from "../adapters/bilibili";
import { ToolFault } from "../../shared/mcp";
import { mediaOutputs, mediaInputs } from "../../shared/media";
import { keyterms, model, transcribe, Notice, type Segment } from "./scribe";
import { boundedBody } from "../../shared/crypto";
import type { Env } from "../env";
import { Bill, Limited } from "../policy/credits";
import { Meter, ask, lookup } from "../policy/inference";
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
    duration: z.int().positive().max(3600),
    title: z.string().optional(),
    language: mediaInputs.transcript.language,
    start: z.number(),
    end: z.number(),
  }),
]);
export function blocks({ start, end }: { start: number; end: number }) {
  const offsets = [Math.floor(start / 60) * 60];
  if (end > offsets[0] + 60) offsets.push(offsets[0] + 60);
  return offsets;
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
      throw new Notice("NOT_FOUND", "No public subtitles in this language");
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
          ["elevenlabs", model, "bili", "v3", m.cid, m.language, o / 60].join(
            ":",
          ),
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
        const segments: Segment[] = [];
        let fetched = Infinity;
        let seconds = 0,
          charged_minutes = 0;
        if (missing) {
          const apiKey = env.ELEVENLABS_API_KEY;
          if (!apiKey?.trim())
            throw new Notice(
              "TOOL_UNAVAILABLE",
              "Speech recognition is not configured",
              undefined,
              false,
            );
          const info = await cachedVideo(m.video, m.part, m.cid).catch(
            () => undefined,
          );
          const terms = keyterms(
            [m.title ?? "", info?.title ?? "", info?.part ?? ""],
            info ? [...info.tags, info.author] : [],
          );
          const pending = keys.flatMap((key, i) => {
            if (hits.has(key)) return [];
            const offset = offsets[i],
              duration = Math.min(60, m.duration - offset);
            if (duration <= 0) throw Error();
            return [
              {
                key,
                offset,
                duration,
                n: Math.ceil(duration * (terms.length ? 1.25 : 1)),
              },
            ];
          });
          const slot = await meter!.startAsr(pending);
          if (slot.busy)
            throw new Notice("BUSY", "Transcription busy; retry later");
          if (!slot.jobs)
            throw new Notice(
              "BUDGET_EXHAUSTED",
              "Transcription quota exhausted; retry later",
            );
          for (const hit of slot.hits) hits.set(hit.key, hit);
          const jobs = slot.jobs.map((job) => ({
            ...job,
            sent: false,
            value: undefined as Segment[] | undefined,
          }));
          try {
            for (const job of jobs) {
              const { offset, duration } = pending.find(
                (b) => b.key === job.key,
              )!;
              const bytes = await origin(
                env,
                { video: m.video, part: m.part, start: offset },
                signal,
                true,
              );
              if (!bytes.length) throw Error();
              job.value = await transcribe(
                apiKey,
                bytes,
                m.language,
                terms,
                offset,
                duration,
                signal,
                () => {
                  job.sent = true;
                },
              );
              hits.set(job.key, {
                key: job.key,
                value: job.value,
                expires: Date.now() + 86400000,
              });
              seconds += duration;
              charged_minutes++;
            }
          } finally {
            await Promise.all(
              jobs.map(({ token, sent, value }) => {
                if (value) return meter!.stage(token, value);
                return ask(env, "finish", { token, sent });
              }),
            );
          }
        }
        for (const key of keys) {
          const hit = hits.get(key)!;
          segments.push(...hit.value);
          fetched = Math.min(fetched, hit.expires - 86400000);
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
                    ? toolFailure(e.code, e.message, e.retryable, e.retry)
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
