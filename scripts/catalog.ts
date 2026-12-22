import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createNovelSoundServer } from "../servers/tomato-novel/src/server";
import { schemas } from "../servers/bilibili/tools";
import { digestTool, digestsTool } from "../shared/tools";
import { feedbackTool } from "../shared/tools";
import { schemas as music } from "../servers/netease-music/tools";
import { services as catalog, type Service as Entry } from "../shared/services";
import { readFile, writeFile } from "node:fs/promises";
import assert from "node:assert/strict";
const tomatoTitles = [
  { name: "search_works", title: "搜索作品（小说/短剧/漫剧/漫画/听书）" },
  { name: "get_homepage", title: "首页推荐流 / 频道列表" },
  { name: "get_categories", title: "分类页（频道分类）" },
  { name: "get_hot_search", title: "热搜榜" },
  { name: "get_rank_catalog", title: "排行榜目录（榜单名 / 分类）" },
  { name: "get_rank_board", title: "排行榜榜单内容" },
  { name: "get_book_detail", title: "作品详情（小说/听书/漫画）" },
  { name: "get_book_directory", title: "作品目录（章节列表）" },
  {
    name: "get_chapter_content",
    title: "章节正文（含插图的小说图文正文）",
  },
  { name: "get_chapter_digest", title: "章节梗概" },
  { name: "get_chapter_digests", title: "批量章节梗概" },
  { name: "get_book_tones", title: "听书音色列表" },
  { name: "get_audio_source", title: "听书音频地址（单章）" },
  { name: "get_chapter_timeline", title: "边听边读字幕轨（时间轴）" },
  { name: "get_series_detail", title: "短剧 / 漫剧系列详情" },
  { name: "get_manga_images", title: "漫画章节图片" },
  { name: "get_book_comments", title: "书评列表（作品评论）" },
  { name: "get_chapter_reviews", title: "章评 / 段评（按段落汇总）" },
  { name: "get_related_works", title: "关联作品（原著小说 / 改编短剧）" },
  { name: "get_author_profile", title: "作者主页" },
  { name: "get_chapter_summaries", title: "批量章节预览与摘要" },
  { name: "get_item_info", title: "章节反查所属作品" },
  { name: "get_book_adaptation", title: "小说改编剧与章节映射" },
  { name: "get_category_results", title: "分类选书与筛选" },
  { name: "resolve_link", title: "解析番茄书籍链接" },
  { name: "list_read_apis", title: "查询只读接口目录" },
  { name: "call_read_api", title: "通用只读 API 调用（/api/v1/*）" },
];
async function snapshot(file: string, value: unknown) {
  const data = JSON.stringify(value, null, 2) + "\n";
  if (process.argv.includes("--check"))
    assert.deepEqual(
      JSON.parse(await readFile(file, "utf8")),
      JSON.parse(data),
    );
  else await writeFile(file, data);
}
async function toolsFor(e: Entry) {
  let tools;
  if (e.slug === "tomato-novel") {
    const [a, b] = InMemoryTransport.createLinkedPair();
    const server = createNovelSoundServer(
      {} as Parameters<typeof createNovelSoundServer>[0],
    );
    const client = new Client({ name: "docs", version: "1" });
    await Promise.all([server.connect(a), client.connect(b)]);
    tools = [...(await client.listTools()).tools, digestTool, digestsTool];
    const serverInfo = client.getServerVersion(),
      instructions = client.getInstructions();
    await client.close();
    assert.ok(serverInfo && instructions);
    await snapshot("catalog/tomato.json", { serverInfo, instructions });
  } else if (e.slug === "bilibili") tools = schemas;
  else if (e.kind === "inline") tools = music;
  else throw Error("Missing build-time tool definitions: " + e.slug);
  return [...tools, feedbackTool];
}

if (import.meta.main) {
  const index = (
    await Promise.all(
      catalog.map(async (e) =>
        (await toolsFor(e))
          .filter((t) => t.name !== feedbackTool.name)
          .map((t) => ({
            service: e.slug,
            name: t.name,
            title:
              (e.kind === "service" ? tomatoTitles : []).find(
                (x) => x.name === t.name,
              )?.title ??
              t.title ??
              "",
            description: "description" in t ? t.description : undefined,
            annotations: "annotations" in t ? t.annotations : undefined,
            inputSchema: t.inputSchema,
            outputSchema: "outputSchema" in t ? t.outputSchema : undefined,
          })),
      ),
    )
  ).flat();
  assert.equal(index.length, 51);
  await snapshot("catalog/tools.json", index);
}
