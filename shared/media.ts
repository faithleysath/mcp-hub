import { freshnessSchema } from "./contracts";
import { z } from "zod";

const str = z.string(),
  num = z.number();
const limit = (max: number, def: number) =>
  z.int().positive().max(max).default(def);
const mediaBase = {
  video: str
    .trim()
    .min(1)
    .max(512)
    .describe("BV, AV, official video URL or b23.tv share"),
  part: z
    .int()
    .min(1)
    .max(10000)
    .optional()
    .describe("One-based part, inherited from the video link when omitted"),
};
const start = z
  .int()
  .min(0)
  .max(7199)
  .default(0)
  .describe("Start time in seconds");
export const mediaInputs = {
  overview: {
    ...mediaBase,
    start,
    duration: limit(7200, 7200).describe("Analysis window in seconds"),
    frames: limit(12, 8).describe("Number of representative frames"),
    include_images: z
      .boolean()
      .default(true)
      .describe("Include a contact sheet"),
  },
  transcript: {
    ...mediaBase,
    start: z
      .int()
      .min(0)
      .max(3599)
      .default(0)
      .describe("Start time in seconds"),
    duration: z
      .int()
      .min(5)
      .max(60)
      .default(60)
      .describe("Transcript window in seconds"),
    source: z
      .enum(["auto", "subtitle", "asr"])
      .default("auto")
      .describe("Caption or speech recognition strategy"),
    language: str
      // ISO 639-1: https://www.loc.gov/standards/iso639-2/ISO-639-2_utf-8.txt
      .regex(
        /^(auto|a[abefkmnrsvyz]|b[aegimnors]|c[aehorsuvy]|d[aevz]|e[elnostu]|f[afijory]|g[adlnuv]|h[aeiortuyz]|i[adegikostu]|j[av]|k[agijklmnorsuvwy]|l[abginotuv]|m[ghiklnrsty]|n[abdeglnorvy]|o[cjmrs]|p[ailst]|qu|r[mnouw]|s[acdegiklmnoqrstuvw]|t[aeghiklnorstwy]|u[gkrz]|v[eio]|w[ao]|xh|y[io]|z[ahu])$/,
      )
      .default("auto")
      .describe(
        "ISO 639-1; auto selects Chinese subtitles and detects speech language",
      ),
  },
  frames: {
    ...mediaBase,
    timestamps: z
      .array(z.int().min(0).max(3599))
      .min(1)
      .max(4)
      .describe("Whole seconds spanning no more than 60 seconds"),
    quality: z
      .enum(["360p", "480p"])
      .default("360p")
      .describe("Requested frame resolution"),
  },
};

export const mediaOutputs = {
  frames: z.strictObject({
    freshness: freshnessSchema,
    video: str,
    part: num,
    source: z.enum(["dash", "videoshot_fallback"]),
    frames: z.array(
      z.strictObject({ requested: num, actual: num, width: num, height: num }),
    ),
  }),
  overview: z.strictObject({
    freshness: freshnessSchema,
    video: str,
    part: num,
    duration: num,
    source: z.literal("videoshot"),
    coverage: z.strictObject({
      start: num,
      end: num,
      complete: z.boolean(),
      next_start_seconds: num.optional(),
    }),
    sampling: z.strictObject({
      sampled_frames: num,
      method: z.literal("index"),
    }),
    segments: z.array(z.strictObject({ start: num, end: num, layout: str })),
    peaks: z.array(
      z.strictObject({ time: num, pixel: num, hist: num, score: num }),
    ),
    frames: z.array(z.strictObject({ time: num, edge_density: num })),
  }),
  transcript: z.strictObject({
    freshness: freshnessSchema,
    source: z.enum(["asr", "subtitle"]),
    language: str,
    start: num,
    end: num,
    subtitle_kind: z.enum(["human", "ai"]).optional(),
    charged_minutes: num.optional(),
    segments: z.array(z.strictObject({ start: num, end: num, text: str })),
  }),
};
