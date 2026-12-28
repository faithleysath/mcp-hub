import { keywords } from "../shared/tool-keywords";
import {
  toolTitles,
  toolDescriptions,
  portalToolDescription,
} from "../web/content/tool-titles.zh-CN";
import { basename, relative, join, sep } from "node:path";
import { createHash } from "node:crypto";
import { readdir, mkdir, readFile, writeFile, cp, rm } from "node:fs/promises";
import { build as bundle } from "esbuild";
import { entries, staticAssets, type Tool } from "../web/content/portal";
import {
  renderSitePages,
  renderConsentPage,
  renderErrorPages,
} from "../web/views/render";
import { headers } from "../shared/security";
export async function assets() {
  const files = new Map<string, Uint8Array>();
  const urls = new Map<string, `/${string}`>();
  function add(name: string, bytes: Uint8Array) {
    const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
    const url: `/${string}` = `/assets/${basename(name).replace(/\.[^.]+$/, "." + hash + "$&")}`;
    files.set(url, bytes);
    urls.set("/" + name, url);
  }
  const discovery: Tool[] = JSON.parse(
    await readFile("catalog/tools.json", "utf8"),
  );
  for (const { slug } of entries) {
    const contracts = discovery
      .filter((t) => t.service === slug)
      .map((t) => ({
        name: t.name,
        description: t.description,
        annotations: t.annotations,
        inputSchema: t.inputSchema,
        outputSchema: t.outputSchema,
      }));
    add(slug + ".json", Buffer.from(JSON.stringify(contracts)));
  }
  for (const name of staticAssets)
    add(name, await readFile("web/assets/" + name));
  {
    const name = "style.css";
    const css = (
      await Promise.all(
        ["base", "components", "catalog", "consent", "garden"].map((part) =>
          readFile(`web/styles/${part}.css`, "utf8"),
        ),
      )
    ).join("\n");
    add(
      name,
      Buffer.from(
        css.replaceAll(/url\("\.(\/[^"]+)"\)/g, (_, path) => {
          return 'url("' + url(path) + '")';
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
    metafile: true,
  });
  for (const input of Object.keys(result.metafile.inputs))
    if (!/^web\/client\/.*\.ts$/.test(input))
      throw Error("Unexpected browser input " + input);
  for (const file of result.outputFiles)
    add(basename(file.path), file.contents);
  function url(path: string) {
    const value = urls.get(path);
    if (!value) throw Error("未知资源 " + path);
    return value;
  }
  return { files, url, discovery };
}
export async function pages(build?: Awaited<ReturnType<typeof assets>>) {
  const { url, discovery } = build ?? (await assets());
  const names = new Set(discovery.map((t) => t.id));
  const singleSource = new Set(["tomato-novel", "files"]);
  const translatedCount = discovery.filter(
    (t) => !singleSource.has(t.service),
  ).length;
  if (
    names.size !== discovery.length ||
    Object.keys(toolTitles).length !== names.size ||
    Object.keys(keywords).length !== names.size ||
    Object.keys(toolDescriptions).length !== translatedCount ||
    discovery.some(
      (t) =>
        t.id !== t.service + "." + t.name ||
        !toolTitles[t.id]?.trim() ||
        (singleSource.has(t.service)
          ? t.id in toolDescriptions
          : !toolDescriptions[t.id]?.trim()) ||
        !portalToolDescription(t).trim() ||
        !keywords[t.id]?.trim(),
    )
  )
    throw new Error(
      "Portal copy and search keywords must match the catalog exactly",
    );
  return renderSitePages(discovery, url);
}
export async function consentHtml(authorize: string) {
  await mkdir("build", { recursive: true });
  await writeFile(
    "build/oauth-consent.ts",
    "export const consent=" + JSON.stringify(authorize) + ";\n",
  );
}
export function checkAssets(path: string, body: string, files: Set<string>) {
  const base = new URL(path, "https://local.invalid");
  const refs: string[] = [];
  if (path.endsWith(".css")) {
    for (const [, url] of body.matchAll(
      /(?:url\(\s*|@import\s+)(?!url\()['"]?([^'"\s)]+)['"]?/gi,
    ))
      refs.push(url);
  } else {
    for (const [, url] of body.matchAll(/\sdata-contracts="([^"]+)"/g))
      refs.push(url);
    for (const [tag] of body.matchAll(
      /<(?:script|img|link|source|video|audio|image)\b[^>]*>/gi,
    )) {
      for (const [, attr, value] of tag.matchAll(
        /\s(src|href|poster|srcset)\s*=\s*["']([^"']+)["']/gi,
      )) {
        if (attr.toLowerCase() === "srcset")
          refs.push(...value.split(",").map((x) => x.trim().split(/\s+/)[0]));
        else refs.push(value);
      }
    }
  }
  for (const ref of refs) {
    if (ref.startsWith("#")) continue;
    const url = new URL(ref, base);
    if (url.origin === base.origin && !files.has(url.pathname))
      throw Error(path + ": missing asset " + url.pathname);
  }
}
if (import.meta.main) {
  const build = await assets();
  const authorization = renderConsentPage(build.url);
  const errors = renderErrorPages(build.url);
  await consentHtml(authorization);
  await writeFile(
    "build/auth-error.ts",
    "export const errors=" + JSON.stringify(errors) + ";\n",
  );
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
    const output = new Set(
      (await readdir("dist", { recursive: true, withFileTypes: true }))
        .filter((f) => f.isFile())
        .map(
          (f) =>
            "/" +
            relative("dist", join(f.parentPath, f.name)).split(sep).join("/"),
        ),
    );
    for (const html of Object.values(errors))
      checkAssets("/auth/github", html, output);
    checkAssets("/authorize", authorization, output);
    for (const path of output)
      if (/\.(html|css)$/.test(path))
        checkAssets(path, await readFile("dist" + path, "utf8"), output);
  }
}
