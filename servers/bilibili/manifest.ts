import { tools } from "./tools";
export const manifest = {
  slug: "bilibili",
  serverInfo: { name: "bilibili", version: "2.0.0" },
  instructions:
    "Read public Bilibili resources. Use resolve_link for IDs, official URLs or b23.tv shares. Pass IDs as strings. Use get_video for aid and part-specific cid. Parts start at 1; a URL selection and explicit part must agree. Times are in seconds. Page with next_offset or next_cursor until null, keeping filters unchanged. Use get_overview to locate scenes, get_frames for stills and get_transcript for captions or speech. Use get_season for media, season or episode IDs. Unavailable entries and limited comment previews may be incomplete.",
  tools,
} as const;
