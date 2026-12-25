import { keywords } from "../shared/tool-keywords";
import { toolTitles, toolDescriptions } from "../web/copy/tool-titles.zh-CN";
import { basename } from "node:path";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile, cp, rm } from "node:fs/promises";
import { build as bundle } from "esbuild";
import {
  descriptions,
  posters,
  entries,
  title,
  parameters,
  address,
  escape,
} from "../web/components";
import { nav, footer, I } from "../web/shell";
import { headers } from "../shared/security";
import { home } from "../web/pages/home";
import { servers } from "../web/pages/servers";
import { detail } from "../web/pages/detail";
import { consent } from "../web/pages/consent";
import { account } from "../web/pages/account";
export async function assets() {
  const files = new Map<string, Uint8Array>();
  const urls = new Map<string, string>();
  function add(name: string, bytes: Uint8Array) {
    const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
    const url =
      "/assets/" + basename(name).replace(/\.[^.]+$/, "." + hash + "$&");
    files.set(url, bytes);
    urls.set("/" + name, url);
  }
  const font = "files/bricolage-grotesque-latin-wght-normal.woff2";
  const images = [...new Set(posters)].map((i) => "files/" + i + ".svg");
  for (const name of [
    font,
    "files/ibm-plex-mono-latin-400-normal.woff2",
    ...images,
    "cat.svg",
    "garden.svg",
    "ink.png",
  ])
    add(name, await readFile("web/assets/" + name));
  {
    const name = "style.css";
    const css = (
      await Promise.all(
        ["base", "catalog", "components", "consent", "garden"].map((part) =>
          readFile(`web/styles/${part}.css`, "utf8"),
        ),
      )
    ).join("\n");
    add(
      name,
      Buffer.from(
        css.replaceAll(/url\("\.(\/[^"]+)"\)/g, (_, path) => {
          const url = urls.get(path);
          if (!url) throw Error("未知资源 " + path);
          return 'url("' + url + '")';
        }),
      ),
    );
  }
  const result = await bundle({
    entryPoints: ["web/client/main.ts", "web/client/consent.ts"],
    bundle: true,
    format: "esm",
    outdir: "dist",
    target: "es2022",
    minify: true,
    write: false,
  });
  for (const file of result.outputFiles)
    add(basename(file.path), file.contents);
  function render(html: string) {
    return html
      .replaceAll(/(src|href)="(\/[^"]+)"/g, (attr, key, path) =>
        urls.has(path) ? key + '="' + urls.get(path) + '"' : attr,
      )
      .replace(
        '<link rel="stylesheet"',
        '<link rel="preload" as="font" type="font/woff2" crossorigin href="' +
          urls.get("/" + font) +
          '">\n<link rel="stylesheet"',
      );
  }
  return { files, render };
}

export async function pages(build?: Awaited<ReturnType<typeof assets>>) {
  const { render } = build ?? (await assets());
  const discovery: {
    id: string;
    service: string;
    name: string;
    title: string;
    description?: string;
    inputSchema: unknown;
  }[] = JSON.parse(await readFile("catalog/tools.json", "utf8"));
  const names = new Set(discovery.map((t) => t.id));
  if (
    names.size !== discovery.length ||
    [toolTitles, toolDescriptions, keywords].some(
      (map) => names.size !== Object.keys(map).length,
    ) ||
    discovery.some(
      (t) =>
        t.id !== t.service + "." + t.name ||
        !toolTitles[t.id]?.trim() ||
        !toolDescriptions[t.id]?.trim() ||
        !keywords[t.id]?.trim(),
    )
  )
    throw new Error(
      "Portal copy and search keywords must match the catalog exactly",
    );
  const html = await readFile("web/index.html", "utf8");
  const files: Record<string, string> = {};
  function page(path: string, name: string, main: string, active = path) {
    files[path + ".html"] = render(
      (path === "account"
        ? html
            .replace("<body>", '<body class="space">')
            .replace("<main>", '<main id="space">')
        : html
      )
        .replace("<!--title-->", () => name)
        .replace("<!--nav-->", () => nav(active))
        .replace("<!--main-->", () => main)
        .replace("<!--footer-->", () => footer),
    );
  }
  page("index", "接线花园", home());
  const cards = entries.map((e, i) => {
    const tools = discovery.filter((t) => t.service === e.slug);
    if (tools.length !== e.tools.length)
      throw Error(e.slug + " 工具目录不完整");
    const image = posters[i];
    const poster = `<div class="poster poster${image}"><img width="420" height="${[350, 225, 262, 252, 275][image]}" src="/files/${image}.svg" alt=""></div>`;
    const badge = '<span class="tag status">待核对</span>';
    const searchTerms = (t: (typeof tools)[number]) =>
      [
        t.id,
        t.title,
        toolTitles[t.id],
        toolDescriptions[t.id],
        keywords[t.id],
        t.description,
      ].join(" ");
    const docs = tools
      .map(
        (t) =>
          `<details class="tool" data-tool="${escape(t.id)}" data-search="${escape(searchTerms(t))}"><summary><b>${escape(t.name)}</b><span>${escape(toolTitles[t.id])}</span>${I("plus")}</summary><div class="params"><p>${escape(toolDescriptions[t.id])}</p>${parameters(t.inputSchema)}${address(t.id)}</div></details>`,
      )
      .join("");
    page(
      "servers/" + e.slug,
      title(e),
      detail(e, i, poster, badge, tools, docs),
      "servers",
    );
    return `<a class="tile" href="/servers/${e.slug}" data-tags="${escape(e.tags.join(" "))}" data-slug="${e.slug}" data-search="${escape(tools.map(searchTerms).join(" "))}">${poster}<div class="caption"><div class="row"><h2>${title(e)}</h2>${badge}${I("up", 24)}</div><p>${descriptions[i]}</p><strong>${tools.length} 个工具 </strong></div></a>`;
  });
  page("servers/index", "服务目录", servers(cards), "servers");
  page("account", "我的空间", account());
  page(
    "404",
    "404",
    '<div class="wrap inner"><h1>404 · 页面不存在</h1><a href="/">返回首页</a></div>',
  );
  return files;
}
export async function consentHtml(authorize: string) {
  await mkdir("build", { recursive: true });
  await writeFile(
    "build/oauth-consent.ts",
    "export const consent=" + JSON.stringify(authorize) + ";\n",
  );
}
if (import.meta.main) {
  const build = await assets();
  await consentHtml(build.render(consent));
  if (!process.argv.includes("--consent")) {
    const files = await pages(build);
    await rm("dist", { recursive: true, force: true });
    await mkdir("dist/servers", { recursive: true });
    for (const [file, body] of Object.entries(files))
      await writeFile("dist/" + file, body);
    await mkdir("dist/assets");
    for (const [url, bytes] of build.files)
      await writeFile("dist" + url, bytes);
    for (const name of ["LICENSE", "IBM-Plex-Mono-LICENSE"])
      await cp("web/assets/files/" + name, "dist/files/" + name);
    await writeFile("dist/_headers", headers);
  }
}
