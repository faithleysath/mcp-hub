import { tools } from "./tools";
export const manifest = {
  slug: "netease-music",
  serverInfo: { name: "netease-music", version: "2.0.0" },
  instructions:
    "Read-only NetEase Cloud Music metadata. Find string IDs with search or resolve_link. Read charts via get_playlist; fetch artwork with get_covers. Pass next_offset as offset or next_cursor as cursor. Reduce limit if truncated. Prefer named tools; list_read_apis lists fixed templates for gaps, not arbitrary URLs. After a simiArtist rate limit wait 60 seconds. st=-100 may reflect regional rights at the query location. No playback, downloads, accounts or writes.",
  tools,
} as const;
