import { basename, relative, join, sep } from "node:path";
import { createHash } from "node:crypto";
import { readdir, mkdir, readFile, writeFile, cp, rm } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { build as bundle } from "esbuild";
import { entries, staticAssets, type Tool } from "../web/content/portal";
import {
  renderSitePages,
  renderConsentPage,
  renderErrorPages,
} from "../web/views/render";
import { headers } from "../shared/security";
export const cssOrder = [
  "base",
  "components",
  "catalog",
  "consent",
  "garden",
] as const;
export type BuiltAssets = {
  files: Map<string, Uint8Array>;
  urls: Map<string, `/${string}`>;
  url: (path: string) => `/${string}`;
  discovery: Tool[];
};
export async function assets(): Promise<BuiltAssets> {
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
    const disk = (await readdir("web/styles"))
      .filter((f) => f.endsWith(".css"))
      .map((f) => f.replace(/\.css$/, ""))
      .sort();
    const declared = [...cssOrder].sort();
    if (JSON.stringify(disk) !== JSON.stringify(declared))
      throw Error(
        `web/styles mismatch cssOrder: disk=${disk.join(",")} declared=${declared.join(",")}`,
      );
    const css = (
      await Promise.all(
        cssOrder.map((part) => readFile(`web/styles/${part}.css`, "utf8")),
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
  return { files, urls, url, discovery };
}
export async function pages(build?: BuiltAssets) {
  const { url, discovery } = build ?? (await assets());
  const names = new Set(discovery.map((t) => t.id));
  if (
    names.size !== discovery.length ||
    discovery.some(
      (t) => t.id !== t.service + "." + t.name || !t.description.trim(),
    )
  )
    throw new Error(
      "Portal discovery catalog entries must be unique and valid",
    );
  return renderSitePages(discovery, url);
}
export async function loadBuiltSite(): Promise<{
  build: BuiltAssets;
  site: Record<string, string>;
}> {
  const dir = process.env.VERIFY_BUILD_DIR;
  if (!dir || !existsSync(join(dir, "urls.json"))) {
    const build = await assets();
    return { build, site: await pages(build) };
  }
  const urls = new Map<string, `/${string}`>(
    Object.entries(
      JSON.parse(readFileSync(join(dir, "urls.json"), "utf8")),
    ) as [string, `/${string}`][],
  );
  const files = new Map<string, Uint8Array>();
  for (const url of urls.values()) files.set(url, await readFile("dist" + url));
  const discovery: Tool[] = JSON.parse(
    await readFile("catalog/tools.json", "utf8"),
  );
  const site: Record<string, string> = {};
  for (const f of await readdir("dist", {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!f.isFile() || !f.name.endsWith(".html")) continue;
    const rel = relative("dist", join(f.parentPath, f.name))
      .split(sep)
      .join("/");
    site[rel] = await readFile("dist/" + rel, "utf8");
  }
  const url = (path: string) => {
    const value = urls.get(path);
    if (!value) throw Error("未知资源 " + path);
    return value;
  };
  return { build: { files, urls, url, discovery }, site };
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
    for (const [, url = ""] of body.matchAll(
      /(?:url\(\s*|@import\s+)(?!url\()['"]?([^'"\s)]+)['"]?/gi,
    ))
      refs.push(url);
  } else {
    for (const [, url = ""] of body.matchAll(/\sdata-contracts="([^"]+)"/g))
      refs.push(url);
    for (const [tag] of body.matchAll(
      /<(?:script|img|link|source|video|audio|image)\b[^>]*>/gi,
    )) {
      for (const [, attr = "", value = ""] of tag.matchAll(
        /\s(src|href|poster|srcset)\s*=\s*["']([^"']+)["']/gi,
      )) {
        if (attr.toLowerCase() === "srcset")
          refs.push(
            ...value.split(",").map((x) => x.trim().split(/\s+/)[0] ?? ""),
          );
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
  if (
    path.endsWith(".html") ||
    path === "/authorize" ||
    path === "/auth/github"
  ) {
    const seen = new Set<string>();
    for (const [, id = ""] of body.matchAll(/\sid="([^"]+)"/g)) {
      if (seen.has(id)) throw Error(path + ": duplicate id " + id);
      seen.add(id);
    }
  }
}
export function checkDocument(
  path: string,
  body: string,
  font: string,
  kind: "page" | "consent" | "error",
) {
  if (!/<html\b[^>]*\blang="zh-CN"/i.test(body))
    throw Error(path + ": missing zh-CN lang attribute");
  if (kind === "error") {
    if (/<script\b|\{\{/i.test(body))
      throw Error(path + ": forbidden script or template placeholder");
    return;
  }
  const preload = body.indexOf(
    `<link rel="preload" as="font" type="font/woff2" crossorigin href="${font}">`,
  );
  const sheet = body.indexOf('rel="stylesheet"');
  if (preload <= 0 || sheet <= preload)
    throw Error(path + ": display font preload must precede stylesheet");
  if (kind === "consent") {
    const slots = [
      ...body.matchAll(/data-(?:nonce|value)="\{\{(\w+)\}\}"/g),
    ].map((m) => m[1]);
    if (
      JSON.stringify(slots) !==
      JSON.stringify([
        "nonce",
        "app",
        "host",
        "resource",
        "prefix",
        "amount",
        "unit",
      ])
    )
      throw Error(path + ": invalid consent template placeholders");
  }
}
if (import.meta.main) {
  const consentOnly = process.argv.includes("--consent");
  const verifyDir = process.env.VERIFY_BUILD_DIR;
  if (
    consentOnly &&
    verifyDir &&
    existsSync(join(verifyDir, "urls.json")) &&
    existsSync("build/oauth-consent.ts") &&
    existsSync("build/auth-error.ts")
  ) {
    process.exit(0);
  }
  const build = await assets();
  const authorization = renderConsentPage(build.url);
  const errors = renderErrorPages(build.url);
  await consentHtml(authorization);
  await writeFile(
    "build/auth-error.ts",
    "export const errors=" + JSON.stringify(errors) + ";\n",
  );
  if (!consentOnly) {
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
    const cssPath = [...build.files.keys()].find((k) => k.endsWith(".css"))!;
    const cssText = new TextDecoder().decode(build.files.get(cssPath)!);
    const font = cssText.match(/url\("([^"]+\.woff2)"\)/)?.[1];
    if (!font || !build.files.has(font))
      throw Error("Missing display font asset referenced from style.css");
    for (const [name, html] of Object.entries(errors)) {
      checkAssets("/auth/github", html, output);
      checkDocument("auth-error/" + name, html, font, "error");
    }
    checkAssets("/authorize", authorization, output);
    checkDocument("/authorize", authorization, font, "consent");
    for (const path of output)
      if (/\.(html|css)$/.test(path)) {
        const body = await readFile("dist" + path, "utf8");
        checkAssets(path, body, output);
        if (path.endsWith(".html")) checkDocument(path, body, font, "page");
      }
    if (verifyDir) {
      await mkdir(verifyDir, { recursive: true });
      await writeFile(
        join(verifyDir, "urls.json"),
        JSON.stringify(Object.fromEntries(build.urls)),
      );
    }
  }
}
