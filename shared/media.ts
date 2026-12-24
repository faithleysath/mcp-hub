import { freshnessSchema } from "./contracts";
import { z } from "zod";

const str = z.string(),
  num = z.number();
const limit = (max: number, def: number) =>
  z.int().positive().max(max).default(def);
import { file, ttl, issued } from "./files";
export const writable = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
};
const describe = {
  describe_image: z.boolean().optional(),
  describe_prompt: str.trim().min(1).max(2000).optional(),
};
const retention = { file_ttl_sec: ttl.optional() };
export const imageDelivery = z
  .strictObject({
    ...retention,
    ...describe,
    save_to_files: z.boolean().optional(),
  })
  .refine(
    (a) =>
      (!a.file_ttl_sec || a.save_to_files) &&
      (!a.describe_prompt || a.describe_image),
  )
  .optional()
  .describe("Save to private storage or describe returned images");
export const delivered = {
  saved_files: z.array(file).optional(),
  descriptions: z.array(str).optional(),
  processing_error: str.optional(),
};
export const language = str.regex(/^(auto|[a-z]{2,3})$/);
export const speech = {
  segments: z.array(z.strictObject({ start: num, end: num, text: str })),
  next_offset_sec: num.nullable(),
};
const clip = {
  start_sec: z.int().min(0).max(3599).default(0).describe("Start in seconds"),
  duration_sec: limit(300, 60).describe("Clip length in seconds"),
};
export const stamps = z.array(num.min(0).max(86400)).min(1).max(8);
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
  audio_clip: {
    ...mediaBase,
    ...clip,
    delivery: z
      .strictObject({
        ...retention,
        transcribe: z.boolean().optional(),
        language: language.optional(),
      })
      .refine((a) => !a.language || a.transcribe)
      .optional()
      .describe("Retention and optional transcription settings"),
  },
  video_clip: {
    ...mediaBase,
    ...clip,
    delivery: z
      .strictObject({
        ...retention,
        ...describe,
        include_overview: z.boolean().optional(),
        frame_timestamps: stamps.optional(),
      })
      .refine(
        (a) =>
          (!a.describe_image || a.include_overview || a.frame_timestamps) &&
          (!a.describe_prompt || a.describe_image),
      )
      .optional()
      .describe("Retention, sampling and optional image analysis"),
  },
  overview: {
    ...mediaBase,
    delivery: imageDelivery,
    start,
    duration: limit(7200, 7200).describe("Analysis window in seconds"),
    frames: limit(12, 8).describe("Number of representative frames"),
    include_images: z
      .boolean()
      .default(true)
      .describe("Include a contact sheet"),
  },
  subtitles: {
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
    language: str
      // ISO 639-1: https://www.loc.gov/standards/iso639-2/ISO-639-2_utf-8.txt
      .regex(
        /^(auto|a[abefkmnrsvyz]|b[aegimnors]|c[aehorsuvy]|d[aevz]|e[elnostu]|f[afijory]|g[adlnuv]|h[aeiortuyz]|i[adegikostu]|j[av]|k[agijklmnorsuvwy]|l[abginotuv]|m[ghiklnrsty]|n[abdeglnorvy]|o[cjmrs]|p[ailst]|qu|r[mnouw]|s[acdegiklmnoqrstuvw]|t[aeghiklnorstwy]|u[gkrz]|v[eio]|w[ao]|xh|y[io]|z[ahu])$/,
      )
      .default("auto")
      .describe("ISO 639-1; auto selects Chinese subtitles"),
  },
  frames: {
    ...mediaBase,
    delivery: imageDelivery,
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

export const clipResult = {
  file,
  link: issued,
  freshness: freshnessSchema,
  processing_error: str.optional(),
};
export const inspection = {
  segments: z.array(z.strictObject({ start: num, end: num, layout: str })),
  peaks: z.array(
    z.strictObject({ time: num, pixel: num, hist: num, score: num }),
  ),
  timestamps: z.array(num),
};
export const mediaOutputs = {
  audio_clip: z.strictObject({
    ...clipResult,
    transcription: z.strictObject(speech).optional(),
  }),
  video_clip: z.strictObject({
    ...clipResult,
    overview: z.strictObject(inspection).optional(),
    timestamps: z.array(num).optional(),
    descriptions: z.array(str).optional(),
  }),
  frames: z.strictObject({
    ...delivered,
    freshness: freshnessSchema,
    video: str,
    part: num,
    source: z.enum(["dash", "videoshot_fallback"]),
    frames: z.array(
      z.strictObject({ requested: num, actual: num, width: num, height: num }),
    ),
  }),
  overview: z.strictObject({
    ...delivered,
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
  subtitles: z.strictObject({
    freshness: freshnessSchema,
    source: z.literal("subtitle"),
    language: str,
    start: num,
    end: num,
    subtitle_kind: z.enum(["human", "ai"]).optional(),
    segments: z.array(z.strictObject({ start: num, end: num, text: str })),
  }),
};
