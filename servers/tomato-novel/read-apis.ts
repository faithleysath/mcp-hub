import { z } from "zod";
import { resourceIdPattern } from "../../shared/contracts";
import type { NovelSoundReader, QueryValue } from "./client";
import { ToolError, asObject, text, int } from "./normalize";

export const homeTabs = {
  book: 2,
  audio: 5,
  drama: 8,
  manga: 9,
  video: 16,
  manju: 24,
};
const channel = z.enum(Object.keys(homeTabs) as (keyof typeof homeTabs)[]);
const id = z.string().regex(resourceIdPattern);
const params = {
  book_id: id.describe("Book ID"),
  post_id: id.describe("Reader story ID"),
  series_id: id.describe("Drama ID"),
  vid: z
    .string()
    .regex(/^[a-zA-Z0-9_-]{1,128}$/)
    .describe("Episode video ID"),
  mode: z.enum(["share", "excerpt"]).describe("Book share format"),
  tab_type: channel.describe("Current channel"),
  last_tab_type: channel.describe("Previous channel"),
  offset: z.int().min(0).max(10000000).describe("Zero-based story offset"),
  session_id: z
    .string()
    .min(1)
    .max(1024)
    .describe("Session from the previous story page"),
};
type Field = keyof typeof params;
type Template = {
  title: string;
  route: string;
  required?: Field;
  optional?: Field[];
};
const registry = {
  recommend_channels: {
    title: "Store channels",
    route: "recommend/channels",
    optional: ["tab_type", "last_tab_type"],
  },
  ugc_stories: {
    title: "Reader stories",
    route: "recommend/ugc-stories",
    optional: ["offset", "session_id"],
  },
  book_share: {
    title: "Book share or excerpt",
    route: "books/{id}/share",
    required: "book_id",
    optional: ["mode"],
  },
  ugc_story_detail: {
    title: "Reader story detail",
    route: "novels/{id}",
    required: "post_id",
  },
  series_share: {
    title: "Drama share details",
    route: "series/{id}/share",
    required: "series_id",
  },
  video_playback: {
    title: "Episode playback metadata",
    route: "videos/{id}",
    required: "vid",
  },
} satisfies Record<string, Template>;
export const apiIds = Object.keys(registry) as (keyof typeof registry)[];
export const callInput = z
  .strictObject(params)
  .partial()
  .extend({ api_id: z.enum(apiIds).describe("Template from list_read_apis") });
export function listReadApis() {
  const items = apiIds.map((api_id) => {
    const { title, required, optional }: Template = registry[api_id];
    return {
      api_id,
      title,
      required: required ?? null,
      optional: optional ?? [],
    };
  });
  return {
    items,
    total: items.length,
    returned: items.length,
    limit: items.length,
  };
}
export const projection = z.object({
  id: z.string().optional(),
  tab_type: channel.optional(),
  title: z.string().optional(),
  url: z.string().optional(),
  description: z.string().optional(),
  duration_seconds: z.number().optional(),
});
export async function callReadApi(
  client: NovelSoundReader,
  a: z.infer<typeof callInput>,
) {
  const { api_id } = a;
  const { route, required, optional = [] }: Template = registry[api_id];
  const key = required ? a[required] : undefined;
  if (
    (required && !key) ||
    Object.keys(a).some(
      (k) => k !== "api_id" && k !== required && !optional.includes(k as Field),
    )
  )
    throw new ToolError(
      "invalid_arguments",
      "Invalid template parameters",
      "Check list_read_apis",
    );
  const query: Record<string, QueryValue> = {};
  for (const field of optional)
    if (a[field] !== undefined) query[field] = a[field];
  if (api_id === "recommend_channels") {
    query.tab_type = homeTabs[a.tab_type ?? "video"];
    query.last_tab_type = a.last_tab_type ? homeTabs[a.last_tab_type] : -1;
  }
  if (api_id === "book_share") query.mode = a.mode ?? "share";
  if (api_id === "video_playback") query.mode = "stream";
  // The reader enforces the fixed 0/200 success policy before projection.
  const payload = await client.get(
    "/api/v1/" + route.replace("{id}", String(key)),
    query,
  );
  const data = asObject(payload)?.data ?? payload;
  const root = asObject(data) ?? {};
  const list =
    api_id === "recommend_channels"
      ? (root.channels ?? root.tab_item ?? data)
      : api_id === "ugc_stories"
        ? (root.stories ?? root.items ?? root.list ?? data)
        : (root.share_info ?? root.video_info ?? data);
  const items = (Array.isArray(list) ? list : [list]).map((value) => {
    const x = asObject(value) ?? {};
    const title =
      text(x.title ?? x.name ?? x.tab_name ?? x.book_name) || undefined;
    if (api_id === "recommend_channels")
      return {
        title,
        tab_type: Object.keys(homeTabs).find(
          (k) => homeTabs[k as keyof typeof homeTabs] === int(x.tab_type),
        ),
      };
    const id =
      text(x.id ?? x.book_id ?? x.story_id ?? x.post_id ?? key) || undefined;
    if (api_id === "video_playback")
      return {
        id,
        title,
        url: text(x.play_url ?? x.main_url ?? x.url) || undefined,
        duration_seconds: int(x.duration_seconds) ?? undefined,
      };
    return {
      id,
      title,
      url: text(x.share_url ?? x.url) || undefined,
      description:
        text(
          x.description ??
            x.excerpt ??
            x.content ??
            x.abstract ??
            (typeof value === "string" ? value : ""),
        ) || undefined,
    };
  });
  const next = int(root.next_offset);
  return {
    api_id,
    items,
    returned: items.length,
    limit: items.length,
    ...(api_id === "ugc_stories"
      ? {
          offset: a.offset ?? 0,
          session_id: text(root.session_id) || undefined,
          next_offset:
            root.has_more !== false && next !== null && next > (a.offset ?? 0)
              ? next
              : null,
        }
      : {}),
  };
}
