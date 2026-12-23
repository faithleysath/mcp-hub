import { tools } from "./tools";
export const manifest = {
  slug: "bilibili",
  serverInfo: { name: "bilibili", version: "1.0.0" },
  instructions: "Read public Bilibili data. Use resolve_link for IDs or full links, not short links. Use get_video to find aid for comments and part-specific cid for danmaku. Parts start at 1. For media use a video and part; times are seconds. Use get_overview to locate scenes, get_frames for stills and get_transcript for captions or speech recognition in short windows. For bangumi supply either ss or ep to get_season.",
  tools,
} as const;
