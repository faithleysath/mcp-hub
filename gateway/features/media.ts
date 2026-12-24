import { start } from "../usage";
import { makeFreshness } from "../../shared/contracts";
import { toolFailure } from "../../shared/failure";
import { z } from "zod";
import { mediaVideo, cachedVideo } from "../adapters/bilibili";
import { ToolFault } from "../../shared/mcp";
import { mediaOutputs, mediaInputs } from "../../shared/media";
import { keyterms, model, transcribe, Notice, type Segment } from "./scribe";
import { boundedBody } from "../../shared/crypto";
import type { Env } from "../env";
import { lookup, acquire, Busy } from "../policy/cache";
async function origin(
  env: Env,
  body: object,
  parent: AbortSignal,
  audio = false,
) {
  const sent_bytes = new TextEncoder().encode(JSON.stringify(body)).length;
  const finish = await start(
    env,
    "hk_media",
    audio ? "audio" : (body as { tool: string }).tool,
    "bytes",
  );
  try {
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
    const bytes = await boundedBody(r, audio ? 1048576 : 512 * 1024);
    await finish("ok", {
      units: sent_bytes + bytes.byteLength,
      meta: { sent_bytes, received_bytes: bytes.byteLength },
    });
    return bytes;
  } catch (e) {
    await finish("failed", { meta: { sent_bytes } });
    throw e;
  }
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
  signal: AbortSignal,
) {
  try {
    const parsed = z.strictObject(mediaInputs[tool]).safeParse(args);
    if (!parsed.success)
      throw new Notice("INVALID_ARGUMENTS", "Check video, part and time range");
    const request = {
      ...parsed.data,
      ...(await mediaVideo(parsed.data.video, parsed.data.part, signal)),
    };
    const transcript = tool === "transcript";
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
    if (transcript) {
      const m = transcriptReply.parse(reply);
      if (m.source === "subtitle") {
        const { cached, fetched_at, ...subtitle } = m;
        data = subtitle;
        freshness = makeFreshness(1800, cached, fetched_at);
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
          (await lookup<Segment[]>(env.DB, keys)).map((h) => [h.key, h]),
        );
        const missing = keys.length - hits.size;
        const segments: Segment[] = [];
        let fetched = Infinity;
        let generated = false;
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
          const lease = await acquire(env.DB, "asr", 180000);
          try {
            for (const hit of await lookup<Segment[]>(env.DB, keys))
              hits.set(hit.key, hit);
            for (const [i, key] of keys.entries()) {
              if (hits.has(key)) continue;
              const offset = offsets[i],
                duration = Math.min(60, m.duration - offset);
              if (duration <= 0) throw Error();
              signal.throwIfAborted();
              const bytes = await origin(
                env,
                { video: m.video, part: m.part, start: offset },
                signal,
                true,
              );
              if (!bytes.length) throw Error();
              const value = await transcribe(
                apiKey,
                bytes,
                m.language,
                terms,
                offset,
                duration,
                signal,
                env,
              );
              const expires = await lease.put(key, "transcript", value);
              hits.set(key, { key, value, expires });
              generated = true;
            }
          } finally {
            await lease.release();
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
        };
        freshness = makeFreshness(
          86400,
          !generated,
          new Date(
            Number.isFinite(fetched) ? fetched : Date.now(),
          ).toISOString(),
        );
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
      {
        headers: {
          "X-MCP-Outcome": "ok",
          "X-MCP-Cache": freshness.cached ? "hit" : "miss",
        },
      },
    );
    await boundedBody(
      res.clone(),
      1024 * (transcript ? 128 : tool === "overview" ? 160 : 384),
    );
    return res;
  } catch (e) {
    if (e instanceof Busy)
      e = new Notice("BUSY", "Transcription busy; retry later");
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
  }
}
