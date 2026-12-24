import { defineGatewayTool } from "./mcp";
import { z } from "zod";
import { writable, mediaInputs, mediaOutputs as outputs } from "./media";
export const mediaTools = {
  audio_clip: defineGatewayTool({
    name: "get_audio_clip",
    title: "Audio clip",
    description:
      "Save an MP3 and issue a short link. Transcription requires at most 60 seconds.",
    annotations: writable,
    input: z
      .strictObject(mediaInputs.audio_clip)
      .refine((a) => !a.delivery?.transcribe || a.duration_sec <= 60),
    output: outputs.audio_clip,
  }),
  video_clip: defineGatewayTool({
    name: "get_video_clip",
    title: "Video clip",
    description:
      "Save an MP4 and issue a short link. Optional overview and frames use clip-relative times.",
    annotations: writable,
    input: z.strictObject(mediaInputs.video_clip),
    output: outputs.video_clip,
  }),
  overview: defineGatewayTool({
    annotations: writable,
    name: "get_overview",
    title: "Visual video overview",
    description:
      "For parts up to two hours, segment video by scene changes and return time coverage, peaks and keyframes. Set include_images=false to skip the contact sheet.",
    input: z.strictObject(mediaInputs.overview),
    output: outputs.overview,
  }),
  subtitles: defineGatewayTool({
    name: "get_subtitles",
    title: "Public subtitles",
    description: "Read public captions only. Missing tracks return NOT_FOUND.",
    input: z.strictObject(mediaInputs.subtitles),
    output: outputs.subtitles,
  }),
  frames: defineGatewayTool({
    annotations: writable,
    name: "get_frames",
    title: "Video frames",
    description:
      "Capture up to four frames within 60 seconds from parts up to one hour. Preview images may replace failed decodes; actual gives capture time.",
    input: z.strictObject(mediaInputs.frames),
    output: outputs.frames,
  }),
};
