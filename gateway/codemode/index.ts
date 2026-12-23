import { MetaError, ToolError, type Call } from "./errors";
import index from "../../catalog/tools.json";
import { catalog, type Entry } from "../../catalog";
import {
  feedbackServiceDescription,
  feedbackServices,
  feedbackTool,
  tools,
  searchArgs,
} from "../../shared/tools";
import type { Env } from "../env";
import { scope, type Scope } from "../mcp/scope";
const all = scope();
export { hub } from "../../shared/tools";
function overview(access: Scope) {
  return catalog
    .filter((e) => access.map[e.slug])
    .map((e) => ({
      service: e.slug,
      name: e.name,
      count: access.map[e.slug].length,
    }));
}
export function hubTools(access: Scope) {
  const services = Object.keys(access.map);
  const summary = overview(access)
    .map((e) => `${e.service} (${e.count})`)
    .join(", ");
  const service = services.length ? { enum: services } : { not: {} };
  return {
    tools: tools.map((tool) => {
      if (tool.name === "run_code") {
        const available = index.filter((t) =>
          access.allowed.has(t.service + "." + t.name),
        );
        const simple = available.find(
          (t) =>
            !("required" in t.inputSchema && t.inputSchema.required?.length),
        );
        const example = simple ?? available[0];
        if (!example) return tool;
        const args = simple ? "{}" : "args";
        const call = `await hub.${normalize(example.service)}.${normalize(example.name)}(${args})`;
        return {
          ...tool,
          description: tool.description + ` Example: return ${call}`,
        };
      }
      const search = tool.name === "search_tools";
      return {
        ...tool,
        description: search
          ? tool.description + ` Available services: ${summary || "none"}.`
          : tool.description,
        inputSchema: {
          ...tool.inputSchema,
          properties: {
            ...tool.inputSchema.properties,
            service: {
              type: "string",
              ...(search ? service : { enum: feedbackServices(services) }),
              description: search
                ? searchArgs.shape.service.description
                : feedbackServiceDescription,
            },
          },
        },
      };
    }),
  };
}
const normalize = (s: string) => s.replaceAll("-", "_");
function resolve<T>(items: T[], name: string, key: (item: T) => string) {
  const matches = items.filter((x) => normalize(key(x)) === normalize(name));
  if (matches.length !== 1)
    throw new MetaError(
      matches.length ? "Ambiguous name" : "Unknown service or tool",
    );
  return matches[0];
}
export function signature(p: any, path = "", depth = 8): string {
  if (depth < 0) return "unknown";
  if (p.const !== undefined) return JSON.stringify(p.const);
  if (p.enum) return p.enum.map((v: unknown) => JSON.stringify(v)).join("|");
  if (p.anyOf) {
    const branches = (x: any): string[] =>
      x.anyOf ? x.anyOf.flatMap(branches) : [signature(x, path, depth)];
    return [...new Set(branches(p))].join("|");
  }
  if (Array.isArray(p.type)) {
    const types = p.type.map((type: string) =>
      signature({ ...p, type }, path, depth),
    );
    return [...new Set(types)].join("|");
  }
  if (p.type === "array") {
    // Category filters are opaque JSON from the upstream, not typed selections.
    if (
      path === "tomato-novel.get_category_results.filters" &&
      p.items &&
      !Object.keys(p.items).length
    )
      return "Array<string|number|boolean|null|object>";
    return "Array<" + signature(p.items ?? {}, path + "[]", depth - 1) + ">";
  }
  if (p.type === "object") {
    if (p.additionalProperties && !Object.keys(p.properties ?? {}).length)
      return `Record<string, ${signature(p.additionalProperties, path + ".*", depth - 1)}>`;
    return (
      "{" +
      Object.entries(p.properties ?? {})
        .map(
          ([k, v]) =>
            k +
            (p.required?.includes(k) ? "" : "?") +
            ":" +
            signature(v, path + "." + k, depth - 1),
        )
        .join(", ") +
      "}"
    );
  }
  return p.type === "integer" ? "number" : (p.type ?? "unknown");
}
const aliases: Record<string, string> = {
  "tomato-novel": "番茄小说",
  bilibili: "b站",
  "netease-music": "网易云 cloudmusic wyy",
};
const keywords: Record<string, string> = {
  search_works:
    "搜索作品 小说 漫剧 听书 短剧 novel motion comic audiobook short drama",
  get_homepage: "首页 推荐 频道",
  get_categories: "分类 选书",
  get_category_results: "分类 筛选 选书",
  get_hot_search: "搜索 热搜 热词",
  get_book_detail: "书籍 作品 小说 详情",
  get_book_directory: "章节 目录 大纲",
  get_chapter_content: "章节 正文 插图",
  search_in_book: "书内 全文 检索",
  search_characters: "搜索角色 人物",
  get_chapter_digest: "章节梗概 剧情 摘要",
  get_chapter_digests: "批量章节梗概 剧情 摘要",
  get_chapter_summaries: "章节预览 摘要",
  get_author_profile: "作者 主页",
  get_manga_images: "漫画 图片",
  get_item_info: "章节 归属",
  get_related_works: "关联作品 推荐",
  get_book_adaptation: "小说 改编 映射",
  resolve_link: "解析 分享 链接 短链",
  list_read_apis: "接口目录",
  call_read_api: "接口 调用",
  bili_search: "搜索 视频 用户 直播",
  bili_hot_search: "搜索 热搜",
  bili_resolve: "解析 链接 编号",
  bili_overview: "视频 导览 代表帧",
  bili_frames: "定点截帧 截图",
  bili_video: "视频详情 分P",
  bili_related: "相关视频 推荐",
  bili_comments: "视频评论",
  bili_popular: "热门视频",
  bili_user: "用户资料",
  bili_live_areas: "直播分区",
  bili_live_room: "直播间 主播",
  netease_search: "搜索音乐 歌曲",
  netease_search_discovery: "搜索 热搜 联想",
  netease_resolve_link: "解析 分享 链接 短链",
  netease_charts: "排行榜 榜单",
  netease_songs: "歌曲 音质 权限",
  netease_album: "专辑",
  netease_artist: "歌手 热门歌曲",
  netease_artist_catalog: "歌手目录",
  netease_similar: "相似 推荐",
  netease_comment_replies: "评论 回复 楼中楼",
  netease_song_insights: "歌曲百科 副歌 红心",
  netease_new_releases: "新歌 新碟",
  netease_style_catalog: "曲风 风格",
  netease_podcast: "播客 节目",
  netease_discover_podcasts: "播客 排行榜",
  netease_mv: "音乐视频 详情",
  netease_discover_mvs: "音乐视频 排行榜",
  netease_recommended_public: "公共精选 推荐",
  netease_covers: "封面 图片",
  netease_list_read_apis: "接口 模板目录",
  netease_call_read_api: "接口 模板 调用",
  get_series_detail: "漫剧 短剧 motion comic short drama episode",
  get_series_comments: "漫剧 热评 弹幕 motion comic hot comment danmaku",
  get_chapter_comments: "段评 章评 弹幕 paragraph comment bullet danmaku",
  get_chapter_reviews: "段评 章评 paragraph comment review",
  get_book_comments: "书评 热评 hot comment review",
  get_book_circle: "书圈 book club community discussion",
  get_book_quotes: "划线 书摘 highlight underline quote excerpt",
  get_book_tones: "听书音色 audiobook voice tone tts",
  get_audio_source: "听书 audiobook audio",
  get_chapter_timeline: "听书 字幕 audiobook subtitle timestamp",
  get_media_comments: "弹幕 听书 danmaku audiobook comment",
  get_rank_catalog: "排行榜 巅峰榜 peak ranking chart",
  get_rank_board: "排行榜 巅峰榜 peak ranking chart",
  bili_danmaku: "弹幕 danmu bullet comment",
  bili_season: "番剧 anime bangumi episode",
  bili_transcript: "字幕 转写 subtitle caption transcription",
  netease_playlist: "歌单 playlist",
  netease_discover_playlists: "歌单 playlist",
  netease_comments: "评论 热评 hot top comment",
  netease_lyrics: "歌词 lyric",
};
const services = new Map<string, { names: string; metadata: string }>(
  catalog.map((e) => [
    e.slug,
    {
      names: [e.name, aliases[e.slug]].join(" "),
      metadata: [...e.tags, e.summary].join(" ").toLowerCase(),
    },
  ]),
);
function detailSchema(t: object) {
  return JSON.parse(
    JSON.stringify(t, (key, value) => {
      if (
        key === "$schema" ||
        (key === "minimum" && value === Number.MIN_SAFE_INTEGER) ||
        (key === "maximum" && value === Number.MAX_SAFE_INTEGER)
      )
        return undefined;
      return value;
    }),
  );
}
export function search(input: unknown, access: Scope = all) {
  const parsed = searchArgs.safeParse(input);
  if (!parsed.success)
    throw new MetaError(
      parsed.error.issues.some((i) => i.path[0] === "cursor")
        ? "Invalid cursor: use nextCursor from the previous page"
        : "Invalid search_tools arguments: check types, limit (1–50) and unknown fields",
    );
  const a = parsed.data;
  const fold = (s: string) => normalize(s.toLowerCase());
  const terms = fold(a.query ?? "")
    .split(/\s+/)
    .filter(Boolean)
    .map((term) =>
      /^[a-z]{3,}s$/.test(term) && !term.endsWith("ss")
        ? term.slice(0, -1)
        : term,
    );
  // Only fall back to broad metadata when no tool matches directly.
  type Match = { t: (typeof index)[number]; rank: number };
  const direct: Match[] = [],
    related: Match[] = [];
  for (const t of index) {
    if (
      !access.allowed.has(t.service + "." + t.name) ||
      (a.service && fold(a.service) !== fold(t.service)) ||
      (a.tool && fold(a.tool) !== fold(t.name))
    )
      continue;
    const service = services.get(t.service)!;
    const haystack = fold(
      [
        t.service,
        service.names,
        t.name,
        t.description,
        t.title,
        keywords[t.name],
      ].join(" "),
    );
    const extra = terms.filter((term) => !haystack.includes(term));
    if (!extra.every((term) => service.metadata.includes(term))) continue;
    const name = fold(t.name),
      slug = fold(t.service),
      title = fold(t.title);
    const rank = terms.includes(name)
      ? 3
      : terms.includes(slug)
        ? 2
        : terms.some((term) => name.includes(term) || title.includes(term))
          ? 1
          : 0;
    (extra.length ? related : direct).push({ t, rank });
  }
  const found = (direct.length ? direct : related).sort(
    (a, b) => b.rank - a.rank,
  );
  const total = found.length,
    offset = Number(a.cursor ?? 0);
  if (offset > total || (total > 0 && offset === total))
    throw new MetaError("Invalid cursor: offset out of range");
  const notice = [
    access.notice,
    !found.length && access.allowed.size
      ? "No matches. Choose a service from the service enum and omit query to browse its tools."
      : !access.allowed.size && (a.query || a.tool || a.service)
        ? "No matches. Check endpoint access or try again later."
        : "",
  ]
    .filter(Boolean)
    .join(" ");
  const page = [];
  const header = { total, ...(notice ? { notice } : {}) };
  // Reserve the largest possible cursor before adding whole entries.
  let remaining =
    (a.detail ? 24576 : 12288) -
    encoder.encode(
      JSON.stringify({ ...header, nextCursor: String(total), tools: [] }),
    ).length;
  for (const {
    t: { annotations: _, ...t },
  } of found.slice(offset, offset + (a.limit ?? 20))) {
    const item = {
      signature:
        "hub." +
        normalize(t.service) +
        "." +
        normalize(t.name) +
        "(args: " +
        signature(t.inputSchema) +
        "): Promise<" +
        signature(t.outputSchema ?? {}, t.service + "." + t.name) +
        ">",
      title: t.title,
      ...(a.detail ? detailSchema(t) : {}),
    };
    remaining -=
      encoder.encode(JSON.stringify(item)).length + (page.length ? 1 : 0);
    if (remaining < 0 && page.length) break;
    page.push(item);
  }
  const next = offset + page.length;
  return {
    ...header,
    tools: page,
    ...(next < total ? { nextCursor: String(next) } : {}),
  };
}
function discover(input: unknown, access: Scope) {
  if (input === undefined) return overview(access);
  if (typeof input !== "string") return search(input, access);
  const [service, tool, ...rest] = input.split(".");
  if (!service || tool === "" || rest.length)
    throw new MetaError("Use service or service.tool");
  const page = search({ service, tool, detail: !!tool, limit: 50 }, access);
  if (tool) return page.tools[0] ?? null;
  return page.nextCursor ? page : page.tools;
}
type Image = { type: "image"; mimeType: string; data: string };
const encoder = new TextEncoder();
export function strip(result: any, images: Image[], raw = false) {
  const start = images.length;
  const content = result.content.map((b: any) => {
    if (b.type !== "image") return b;
    const index = images.length < 8 ? images.push(b) - 1 : null;
    return { kind: "image", mimeType: b.mimeType, index };
  });
  const attachments = content.filter((b: any) => b.kind === "image");
  const blocks = content.filter((b: any) => b.kind !== "image");
  let value = result.structuredContent;
  if (!raw && value === undefined) {
    if (blocks.length === 1 && blocks[0].type === "text") {
      value = blocks[0].text;
      try {
        value = JSON.parse(value);
      } catch {
        /* Plain text. */
      }
    } else value = blocks.length ? { content: blocks } : {};
  }
  const json = JSON.stringify(
    raw
      ? { ...result, content }
      : attachments.length
        ? {
            ...(value && typeof value === "object" && !Array.isArray(value)
              ? value
              : { value }),
            images: attachments,
          }
        : value,
  );
  if (encoder.encode(json).length <= 131072) return json;
  images.length = start;
  throw new ToolError(
    "RESULT_TOO_LARGE: response exceeds 128 KiB; narrow the query or paginate.",
  );
}
export function success(
  structuredContent: Record<string, unknown>,
  images: Image[] = [],
) {
  return {
    structuredContent,
    content: [
      { type: "text", text: JSON.stringify(structuredContent) },
      ...images,
    ],
  };
}
const errorKinds = new Map(
  Object.entries({
    budget: ["BUDGET_EXHAUSTED"],
    busy: ["BUSY", "COOLDOWN"],
    rate: ["RATE_LIMITED", "429", "412", "-352"],
    maintenance: ["MAINTENANCE", "503"],
    timeout: ["TIMEOUT"],
    response: ["INVALID_RESPONSE"],
    request: ["REQUEST_FAILED", "-101"],
    missing: [
      "NOT_FOUND",
      "404",
      "-404",
      "BOOK_UNAVAILABLE",
      "RANK_UNAVAILABLE",
      "AUTHOR_UNAVAILABLE",
      "ITEM_UNAVAILABLE",
      "CHAPTER_UNAVAILABLE",
    ],
    limit: ["LIMIT_EXCEEDED", "TOO_LARGE", "TRUNCATED", "413"],
    arguments: [
      "INVALID_ARGUMENT",
      "INVALID_ARGUMENTS",
      "INVALID_REQUEST",
      "INVALID_LINK",
      "INVALID_PATH",
      "TAB_UNAVAILABLE",
      "400",
      "422",
      "-403",
    ],
  }).flatMap(([kind, codes]) => codes.map((code) => [code, kind] as const)),
);

// Summarize by allowlisted categories, never forward arbitrary upstream text.
function failure(
  status: number,
  text: string,
  schema?: { properties?: object },
  detail?: { code?: unknown; status?: number; retryable?: boolean },
): never {
  const code = String(detail?.code ?? "").toUpperCase();
  // Prefer known codes to incidental words in the message or recovery hint.
  const kind = errorKinds.get(code) ?? errorKinds.get(String(detail?.status));
  const hint = kind ? "" : text;
  if (kind === "budget" || /budget|quota|额度|流量已用完|预算/i.test(hint))
    throw new MetaError("BUDGET_EXHAUSTED: check quota before retrying");
  if (kind === "busy" || /busy|cooldown|繁忙|占用|正在使用中/i.test(hint))
    throw new MetaError("BUSY: retry later");
  if (
    kind === "rate" ||
    status === 429 ||
    /\b429\b|rate.?limit|限流|频繁/i.test(hint)
  )
    throw new MetaError("RATE_LIMITED (429): retry later");
  if (
    kind === "maintenance" ||
    status === 503 ||
    /maintenance|维护|媒体服务暂不可用/i.test(hint)
  )
    throw new MetaError("MAINTENANCE: service unavailable");
  if ([401, 403].includes(status))
    throw new MetaError("TOOL_NOT_ALLOWED: Tool not allowed in this endpoint");
  if (status >= 500) throw new MetaError("Tool unavailable");
  if (kind === "timeout" || /\btimeout\b|超时|超过\s*\d+\s*秒/i.test(hint))
    throw new ToolError("TIMEOUT: tool timed out; retry later.");
  if (kind === "response" || /\binvalid_response\b/i.test(hint))
    throw new ToolError("INVALID_RESPONSE: tool returned an invalid response.");
  if (
    kind === "missing" ||
    status === 404 ||
    /not found|不存在|未找到|找不到/i.test(hint)
  )
    throw new ToolError("NOT_FOUND: item not found; check the identifier.");
  if (
    kind === "limit" ||
    status === 413 ||
    /too[ _](many|large|long)|超过\s*\d+(?:\.\d+)?\s*(?:[kmgt]?i?b\b|字节|字符|条|项|个|页|章)|过大|超限|上限|exceed/i.test(
      hint,
    )
  )
    throw new ToolError("LIMIT_EXCEEDED: request fewer items or paginate.");
  if (
    kind === "arguments" ||
    [400, 422, -32602].includes(status) ||
    (!detail?.retryable &&
      /invalid|missing|required|需同时提供|参数|必填|格式|请输入/i.test(hint))
  ) {
    const fields = new Set(text.split(/[^a-zA-Z0-9_]+/));
    const matches = Object.keys(schema?.properties ?? {}).filter((key) =>
      fields.has(key),
    );
    const field = matches.length === 1 ? matches[0] : undefined;
    throw new ToolError(
      `INVALID_ARGUMENTS: check ${field ?? "required fields and types"} with search_tools detail=true.`,
    );
  }
  if (detail?.retryable) throw new ToolError("REQUEST_FAILED: retry later.");
  throw new ToolError("REQUEST_FAILED: check the input or try another item.");
}
export async function run(
  env: Env,
  ipHash: string,
  code: string,
  invoke: (
    e: Entry,
    tool: string,
    args: object,
    signal: AbortSignal,
  ) => Promise<Response>,
  access: Scope = all,
  parent?: AbortSignal,
) {
  const calls: Call[] = [];
  const stop = new AbortController();
  const signal = AbortSignal.any([
    AbortSignal.timeout(60000),
    stop.signal,
    ...(parent ? [parent] : []),
  ]);
  try {
    if (typeof code === "string" && encoder.encode(code).length > 32768)
      throw new MetaError("Code exceeds 32 KiB");
    if (!access.allowed.size)
      throw new MetaError("No tools available in this endpoint");
    if (!ipHash || typeof code !== "string")
      throw new MetaError("Invalid code or configuration");
    if (signal.aborted) throw new MetaError("Timeout");
    const images: Image[] = [];
    let selected: number[] | undefined;
    const { quickjs } = await import("./quickjs");
    const output = await quickjs.run(
      code,
      async (s, t, args, raw) => {
        if (normalize(t) === feedbackTool.name)
          throw new MetaError("submit_feedback forbidden");
        const e = resolve(catalog, s, (x) => x.slug);
        const target = resolve(
          index.filter((x) => x.service === e.slug),
          t,
          (x) => x.name,
        );
        if (!access.allowed.has(e.slug + "." + target.name))
          throw new MetaError(
            "TOOL_NOT_ALLOWED: Tool not allowed in this endpoint",
          );
        if (!args || typeof args !== "object" || Array.isArray(args))
          failure(400, "");
        const call: Call = {
          tool: e.slug + "." + target.name,
          status: "unconfirmed",
        };
        calls.push(call);
        let response: Response | undefined;
        try {
          response = await invoke(e, target.name, args, signal);
          if (!response.ok) {
            const text = await response.text();
            if (
              ![400, 401, 403, 404, 413, 422, 429, 503].includes(
                response.status,
              )
            )
              throw new MetaError("Tool unavailable: " + response.status);
            failure(response.status, text, target.inputSchema);
          }
          const msg = await response.json<any>();
          if (msg.result?.isError || msg.error) {
            const blocks = msg.result?.content;
            const text = Array.isArray(blocks)
              ? blocks
                  .filter((b) => b?.type === "text")
                  .map((b) => b.text)
                  .join(" ")
              : "";
            let detail = msg.error ?? msg.result?.structuredContent;
            if (!detail && text.startsWith("{")) {
              try {
                detail = JSON.parse(text);
              } catch {
                /* Legacy plain text. */
              }
            }
            const message = detail?.message ?? detail?.error;
            failure(
              msg.error?.code,
              typeof message === "string" ? message : text,
              target.inputSchema,
              detail,
            );
          }
          if (!Array.isArray(msg.result?.content))
            throw new MetaError("Invalid tool response");
          const result = strip(msg.result, images, raw);
          if (!signal.aborted) call.status = "succeeded";
          return result;
        } catch (err) {
          if (!signal.aborted) {
            call.status = "failed";
            call.code =
              err instanceof MetaError || err instanceof ToolError
                ? (/^(BUDGET_EXHAUSTED|BUSY|RATE_LIMITED|MAINTENANCE|TOOL_NOT_ALLOWED|NOT_FOUND|LIMIT_EXCEEDED|INVALID_ARGUMENTS|TIMEOUT|INVALID_RESPONSE|REQUEST_FAILED|RESULT_TOO_LARGE)(?=[: ])/.exec(
                    err.message,
                  )?.[0] ?? "TOOL_UNAVAILABLE")
                : "TOOL_UNAVAILABLE";
            const retry = response?.headers.get("Retry-After");
            if (
              retry &&
              /^\d+$/.test(retry) &&
              Number.isSafeInteger(Number(retry))
            )
              call.retryAfter = Number(retry);
          }
          throw err;
        }
      },
      signal,
      access.map,
      (input, keep) => {
        if (!keep) return discover(input, access);
        if (
          !Array.isArray(input) ||
          input.some((i) => !Number.isInteger(i) || i < 0 || i >= images.length)
        )
          throw new MetaError(
            "hub.images.keep expects an array of non-negative integer indices within the collected images",
          );
        selected = [...new Set<number>(input)];
        return null;
      },
    );
    return success(output, selected?.map((i) => images[i]) ?? images);
  } catch (err) {
    const error = signal.aborted
      ? "Timeout"
      : err instanceof MetaError
        ? err.message
        : "Execution failed";
    const receipt = {
      started: calls.length,
      succeeded: 0,
      failed: 0,
      unconfirmed: 0,
      calls,
    };
    for (const call of calls) {
      receipt[call.status]++;
      if (call.status === "unconfirmed")
        call.code = signal.aborted ? "TIMEOUT" : "INTERRUPTED";
    }
    throw new MetaError(error, receipt);
  } finally {
    stop.abort();
  }
}
