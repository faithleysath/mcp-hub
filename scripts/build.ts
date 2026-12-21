import { mkdir, readFile, writeFile, cp, rm } from "node:fs/promises";
import { build as bundle } from "esbuild";
import {
  descriptions,
  entries,
  title,
  parameters,
  address,
  escape,
} from "../web/components";
import { nav, footer, I } from "../web/shell";
import { headers } from "../shared/security";
import { panel } from "../web/pages/admin";
import { home } from "../web/pages/home";
import { servers } from "../web/pages/servers";
import { detail } from "../web/pages/detail";
import { account } from "../web/pages/account";
export async function pages() {
  const discovery: {
    service: string;
    name: string;
    title: string;
    description?: string;
    inputSchema: unknown;
  }[] = JSON.parse(await readFile("catalog/tools.json", "utf8"));
  const html = await readFile("web/index.html", "utf8");
  const files: Record<string, string> = {};
  function page(path: string, name: string, main: string, active = path) {
    files[path + ".html"] = html
      .replace("<!--title-->", () => name)
      .replace("<!--nav-->", () => nav(active))
      .replace("<!--main-->", () => main)
      .replace("<!--footer-->", () => footer);
  }
  page("index", "接线花园", home());
  const cards = entries.map((e, i) => {
    const tools = discovery.filter((t) => t.service === e.slug);
    if (tools.length !== e.tools.length)
      throw Error(e.slug + " 工具目录不完整");
    const poster = `<div class="poster poster${i}"><img src="/files/${i}.svg" alt=""></div>`;
    const badge = '<span class="tag online status">在线</span>';
    const docs = tools
      .map(
        (t) =>
          `<details class="tool" data-tool="${escape(t.name)}"><summary><b>${escape(t.name)}</b><span>${escape(t.title)}</span>${I("plus")}</summary><div class="params"><p>${escape(t.description || "")}</p>${parameters(t.inputSchema)}${address(e.slug + "." + t.name)}</div></details>`,
      )
      .join("");
    page(
      "servers/" + e.slug,
      title(e),
      detail(e, i, poster, badge, tools, docs),
      "servers",
    );
    return `<a class="tile" href="/servers/${e.slug}" data-tags="${escape(e.tags.join(" "))}" data-slug="${e.slug}" data-search="${escape(tools.map((t) => t.name + " " + t.title).join(" "))}">${poster}<div class="caption"><div class="row"><h2>${title(e)}</h2>${badge}${I("up", 24)}</div><p>${descriptions[i]}</p><strong>${tools.length} 个工具 <small class="heat"></small></strong></div></a>`;
  });
  page("servers/index", "服务市场", servers(cards), "servers");
  page("account", "我的空间", account());
  page(
    "404",
    "404",
    '<div class="wrap inner"><h1>404 · 页面不存在</h1><a href="/">返回首页</a></div>',
  );
  return files;
}
export async function adminHtml() {
  await mkdir("build", { recursive: true });
  await writeFile(
    "build/admin-html.ts",
    "export const panel=" + JSON.stringify(panel) + ";\n",
  );
}
if (import.meta.main) {
  await adminHtml();
  if (!process.argv.includes("--admin")) {
    const files = await pages();
    await rm("dist", { recursive: true, force: true });
    await mkdir("dist/servers", { recursive: true });
    for (const [file, body] of Object.entries(files))
      await writeFile("dist/" + file, body);
    for (const file of [
      "style.css",
      "cat.svg",
      "garden.svg",
      "ink.png",
      "files",
      "admin.css",
    ])
      await cp("web/assets/" + file, "dist/" + file, { recursive: true });
    await writeFile("dist/_headers", headers);
    await bundle({
      entryPoints: ["web/client/main.ts", "web/client/admin.ts"],
      bundle: true,
      format: "esm",
      outdir: "dist",
      target: "es2022",
      minify: true,
    });
  }
}
