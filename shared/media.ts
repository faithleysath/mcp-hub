import { z } from "zod";

const str = z.string(),
  num = z.number();
export const mediaOutputs = {
  frames: z.object({
    video: str,
    page: num,
    source: z.enum(["dash", "videoshot_fallback"]),
    frames: z.array(
      z.object({ requested: num, actual: num, width: num, height: num }),
    ),
  }),
  overview: z.object({
    video: str,
    page: num,
    duration: num,
    source: z.literal("videoshot"),
    cached: z.boolean(),
    coverage: z.object({
      start: num,
      end: num,
      complete: z.boolean(),
      nextStart: num.optional(),
    }),
    sampling: z.object({ count: num, method: z.literal("index") }),
    segments: z.array(z.object({ start: num, end: num, layout: str })),
    peaks: z.array(z.object({ time: num, pixel: num, hist: num, score: num })),
    frames: z.array(z.object({ time: num, edge_density: num })),
  }),
  transcript: z.object({
    source: z.enum(["asr", "subtitle"]),
    language: str,
    start: num,
    end: num,
    cached: z.boolean(),
    chargedMinutes: num.optional(),
    segments: z.array(z.object({ start: num, end: num, text: str })),
  }),
};
