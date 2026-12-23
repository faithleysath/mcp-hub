import { freshnessSchema } from "./contracts";
import { z } from "zod";

const str = z.string(),
  num = z.number();
export const mediaOutputs = {
  frames: z.object({
    freshness: freshnessSchema,
    video: str,
    part: num,
    source: z.enum(["dash", "videoshot_fallback"]),
    frames: z.array(
      z.object({ requested: num, actual: num, width: num, height: num }),
    ),
  }),
  overview: z.object({
    freshness: freshnessSchema,
    video: str,
    part: num,
    duration: num,
    source: z.literal("videoshot"),
    cached: z.boolean(),
    coverage: z.object({
      start: num,
      end: num,
      complete: z.boolean(),
      next_start_seconds: num.optional(),
    }),
    sampling: z.object({ count: num, method: z.literal("index") }),
    segments: z.array(z.object({ start: num, end: num, layout: str })),
    peaks: z.array(z.object({ time: num, pixel: num, hist: num, score: num })),
    frames: z.array(z.object({ time: num, edge_density: num })),
  }),
  transcript: z.object({
    freshness: freshnessSchema,
    source: z.enum(["asr", "subtitle"]),
    language: str,
    start: num,
    end: num,
    cached: z.boolean(),
    charged_minutes: num.optional(),
    segments: z.array(z.object({ start: num, end: num, text: str })),
  }),
};
