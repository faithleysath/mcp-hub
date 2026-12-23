import { tools } from "./tools";
export const manifest = {
  slug: "bilibili",
  serverInfo: { name: "bilibili", version: "1.0.0" },
  instructions: "Read public Bilibili data. Use bili_resolve for IDs or full links, not short links. Use bili_video to find aid for comments and part-specific cid for danmaku. Parts and pages start at 1. For media use a video and page; times are seconds. Use bili_overview to locate scenes, bili_frames for stills and bili_transcript for captions or speech recognition in short windows. For bangumi supply either ss or ep to bili_season.",
  tools,
} as const;
