import index from "../../../build/discovery.json";
import type { Env } from "../index";

export const mounts = [
  {
    key: "tomato-novel",
    name: "番茄小说",
    description: "只读搜索作品、阅读章节、生成梗概等 27 个工具。",
  },
  {
    key: "bilibili",
    name: "哔哩哔哩",
    description: "只读搜索视频、查看评论、提取画面和字幕等 15 个工具。",
  },
  {
    key: "netease-music",
    name: "网易云音乐",
    description: "只读搜索歌曲、查询歌单和歌词等 9 个工具。",
  },
  {
    key: "pack",
    name: "个人组合包",
    description:
      "只读使用你选中的工具。保存新版本后，已授权应用也将使用新清单。",
  },
  {
    key: "private",
    name: "私有设备工具",
    description: "允许调用你在本机选中的工具，包括可能修改数据的操作。",
  },
  {
    key: "bilibili-personal",
    name: "哔哩哔哩个人",
    description: "通过设备只读访问登录后的字幕、总结、收藏、稍后再看和历史。",
  },
].map((m) => ({
  ...m,
  path: "/mcp/me/" + m.key,
  scope:
    m.key === "private"
      ? "device:mcp:invoke"
      : m.key === "bilibili-personal"
        ? "bilibili:personal:read"
        : "mcp:" + m.key + ":read",
}));
export type Mount = (typeof mounts)[number];

const tools = index
  .filter((t) => mounts.some((m) => m.key !== "pack" && m.key === t.service))
  .map(({ service, name, ...spec }) => ({
    service,
    tool: name,
    qualified: service.replaceAll("-", "_") + "__" + name,
    spec,
  }));
export const choices = tools.map(({ qualified: name, spec, service }) => ({
  name,
  title: spec.title,
  service,
}));
const defaults = [
  "tomato_novel__get_hot_search",
  "tomato_novel__get_book_detail",
  "bilibili__bili_hot_search",
  "bilibili__bili_video",
  "netease_music__netease_search",
];
export const maxTools = 30;
export function selection(input: unknown): string[] | undefined {
  if (
    !Array.isArray(input) ||
    !input.length ||
    !input.every((n) => choices.some((c) => c.name === n))
  )
    return;
  const names = [...new Set<string>(input)];
  if (names.length <= maxTools) return names;
}
export async function readPack(env: Env, user: string) {
  const row = await env.DB.prepare(
    "SELECT revision,tools_json FROM user_packs WHERE user_id=?",
  )
    .bind(user)
    .first<{ revision: number; tools_json: string }>();
  return row
    ? { revision: row.revision, tools: JSON.parse(row.tools_json) as string[] }
    : { revision: 1, tools: defaults };
}
export function resolveTools(mount: Mount, pack: string[] = []) {
  return tools
    .filter((t) =>
      mount.key === "pack"
        ? pack.includes(t.qualified)
        : t.service === mount.key,
    )
    .map((t) => ({
      ...t,
      public: { ...t.spec, name: mount.key === "pack" ? t.qualified : t.tool },
    }));
}
