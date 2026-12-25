import { z } from "zod";
import { defineGatewayTool, READ_ONLY } from "../../shared/mcp";
import { freshnessSchema } from "../../shared/contracts";
import { id, handle } from "../../shared/files";
import {
  delivered,
  imageDelivery,
  inspection,
  stamps,
  language,
  speech,
  writable,
} from "../../shared/media";
import { plot } from "../../shared/tools";
const str = z.string().trim().min(1);
function def(
  name: string,
  description: string,
  input: z.ZodObject,
  fields: z.ZodRawShape,
  annotations = READ_ONLY,
) {
  return defineGatewayTool({
    name,
    title: name.replaceAll("_", " "),
    description,
    input,
    output: z.strictObject({ ...fields, freshness: freshnessSchema }),
    annotations,
  });
}
const video = { file_id: id, delivery: imageDelivery };
export const tools = [
  def(
    "list_models",
    "List enabled capabilities and configured models.",
    z.strictObject({}),
    {
      models: z.array(z.strictObject({ task: str, provider: str, model: str })),
    },
    { ...READ_ONLY, openWorldHint: false },
  ),
  def(
    "summarize_text",
    "Summarize text (48 KiB) or a text file (120000 characters). Narrative mode extracts plot details.",
    z
      .strictObject({
        text: str.optional().describe("Source text instead of a file"),
        file_id: id.optional(),
        mode: z
          .enum(["concise", "structured", "narrative"])
          .default("concise")
          .describe("Summary format"),
      })
      .refine((a) => !!a.text !== !!a.file_id),
    { ...plot.partial().shape, summary: str },
  ),
  def(
    "describe_image",
    "Describe a private JPEG, PNG or WebP (4 MiB) or a run_code image handle.",
    z
      .strictObject({
        file_id: id.optional(),
        media_handle: handle.optional(),
        prompt: str.max(2000).optional().describe("Question about the image"),
      })
      .refine((a) => !!a.file_id !== !!a.media_handle),
    { description: str },
  ),
  def(
    "transcribe_audio",
    "Transcribe up to 60 seconds of private audio and resume with next_offset_sec.",
    z.strictObject({
      file_id: id,
      start_sec: z.int().min(0).default(0).describe("Start time in seconds"),
      duration_sec: z
        .int()
        .min(1)
        .max(60)
        .default(60)
        .describe("Window length in seconds"),
      language: language.default("auto").describe("Language code or auto"),
      keyterms: z
        .array(str.max(50))
        .max(30)
        .default([])
        .describe("Vocabulary hints"),
    }),
    speech,
  ),
  def(
    "extract_frames",
    "Extract frames at the requested times in seconds.",
    z.strictObject({
      ...video,
      timestamps: stamps.describe("Frame times in seconds"),
    }),
    { timestamps: stamps, ...delivered },
    writable,
  ),
  def(
    "inspect_video",
    "Sample private video and return scene changes and a contact sheet.",
    z.strictObject({
      ...video,
      frames: z
        .int()
        .min(1)
        .max(12)
        .default(8)
        .describe("Target number of representative frames"),
    }),
    { ...inspection, ...delivered },
    writable,
  ),
  def(
    "embed_texts",
    "Embed texts as vectors. For large inputs, use run_code to call this tool in small batches and return only the results you need.",
    z.strictObject({
      texts: z.array(str).min(1).max(32).describe("Texts in input order"),
    }),
    { vectors: z.array(z.array(z.number())) },
  ),
  def(
    "rerank_texts",
    "Rank up to 50 documents by relevance to a query.",
    z.strictObject({
      query: str.describe("Relevance query"),
      documents: z.array(str).min(1).max(50).describe("Candidates to rank"),
    }),
    { results: z.array(z.strictObject({ index: z.int(), score: z.number() })) },
  ),
];
