import { createHash } from "node:crypto";
import { it, expect } from "vitest";
import { assets, pages, checkAssets } from "../../scripts/build";
import { headers } from "../../shared/security";
import { errors } from "#auth-error";
import { renderErrorPages, renderConsentPage } from "../../web/views/render";
import { consent as generated } from "#oauth-consent";
import tools from "../../catalog/tools.json";
import { catalog, toolCount } from "../../catalog";
import { toolTitles } from "../../web/content/tool-titles.zh-CN";
import { title } from "../../web/content/portal";

it("rejects missing local resources in pages, consent and CSS", () => {
  for (const [path, body] of [
    ["/servers/x.html", '<img src="../missing.svg">'],
    ["/authorize", '<script src="/main.js"></script>'],
    ["/assets/style.css", "url('font.woff2?v=1')"],
  ] as const)
    expect(() => checkAssets(path, body, new Set())).toThrow("missing asset");
});
function cacheRules(url: string) {
  let matches = false;
  const values = [];
  for (const line of headers.split("\n")) {
    if (line.startsWith("/"))
      matches = line.endsWith("*")
        ? url.startsWith(line.slice(0, -1))
        : url === line;
    if (matches && line.trim().startsWith("Cache-Control:"))
      values.push(line.trim());
  }
  return values;
}

it("protects static pages without allowing inline scripts", () => {
  expect(headers).toContain("require-trusted-types-for 'script'");
  expect(headers).not.toContain("unsafe-inline");
  expect(headers).toContain("X-Frame-Options: DENY");
  expect(headers).toContain("Cross-Origin-Resource-Policy: same-origin");
  expect(headers).toContain(
    "Cross-Origin-Opener-Policy: same-origin-allow-popups",
  );
  expect(headers).toContain(
    "Permissions-Policy: camera=(), geolocation=(), microphone=()",
  );
});

it("fingerprints the final bytes and applies exactly one cache policy", async () => {
  const { files } = await assets();
  for (const [url, bytes] of files) {
    const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
    expect(url).toContain("." + hash + ".");
    expect(cacheRules(url)).toEqual([
      "Cache-Control: public, max-age=31536000, immutable",
    ]);
  }
  for (const path of ["/", "/servers", "/servers/bilibili", "/account", "/404"])
    expect(cacheRules(path)).toEqual([
      "Cache-Control: public, no-transform, max-age=0, must-revalidate",
    ]);
});

it("serves only the current service contracts and preserves account actions", async () => {
  const build = await assets();
  const site = await pages(build);
  for (const entry of catalog) {
    const html = site["servers/" + entry.slug + ".html"];
    expect(html).not.toMatch(/需认证|tool-copy|id="hint"|class="addr"/);
    expect(html).toContain('id="instructions"');
    expect(html?.includes('id="manage"')).toBe(!!entry.account);
    if (entry.slug === "netease-music") {
      expect(html).toContain('id="open-account"');
      expect(html).toContain("管理歌单与恢复误删");
      expect(html).not.toContain("占位服务");
    }
    const url = build.url("/" + entry.slug + ".json");
    expect(html).toContain('data-contracts="' + url + '"');
    expect(JSON.parse(new TextDecoder().decode(build.files.get(url)))).toEqual(
      build.discovery
        .filter((t) => t.service === entry.slug)
        .map(
          ({ name, description, annotations, inputSchema, outputSchema }) => ({
            name,
            description,
            annotations,
            inputSchema,
            outputSchema,
          }),
        ),
    );
  }
});
it("keeps browser bundles client-only and pages within pre-TSX byte budgets", async () => {
  const build = await assets();
  expect(() => build.url("/missing")).toThrow();
  const scripts = [...build.files].filter(([path]) => path.endsWith(".js"));
  expect(scripts).toHaveLength(2);
  for (const [, bytes] of scripts)
    expect(Buffer.from(bytes).toString()).not.toMatch(
      /jsx-runtime|react-dom|preact|svelte|vue\.runtime/i,
    );
  const site = await pages(build);
  for (const [path, limit] of Object.entries({
    "index.html": 5604,
    "servers/index.html": 28670,
    "servers/bilibili.html": 53000,
    "account.html": 11755,
    "404.html": 11200,
  })) {
    const html = site[path];
    expect(Buffer.byteLength(html), path).toBeLessThanOrEqual(limit);
    expect(html).toMatch(/^<!doctype html><html/);
    expect(html).toContain("<header>");
    expect(html).toContain("<footer>");
    expect(html).toMatch(
      /<script type="module" src="\/assets\/main\.[a-f0-9]+\.js"><\/script>/,
    );
  }
  expect(site["404.html"]).toContain("404 · 这条线没接上");
  expect(site["account.html"]).toContain("<noscript>");
  expect(site["index.html"]).toContain('<dialog id="help"');
  expect(site["servers/bilibili.html"]).toContain('<details class="tool"');
  expect(
    [...generated.matchAll(/data-(?:nonce|value)="\{\{(\w+)\}\}"/g)].map(
      (m) => m[1],
    ),
  ).toEqual(["nonce", "app", "host", "resource", "prefix", "amount", "unit"]);
  expect(generated).toContain('</code> <span id="unit"');
});
it("keeps pricing off the market and preserves service titles", async () => {
  const html = await pages(await assets());
  const consent = generated;
  const market = html["servers/index.html"];
  expect(html["index.html"]).toContain(
    `${catalog.length} 个服务<em>/</em>${toolCount} 个工具`,
  );
  const account = html["account.html"];
  expect(account).toContain(
    'id="garden" viewBox="0 0 1100 464" aria-busy="true"',
  );
  expect(account).toContain(
    '<g id="scene"/><g id="waiting" transform="translate(550 432)"',
  );
  expect(account?.match(/class="cat"/g)).toHaveLength(1);
  expect(account).toMatch(/class="cat"[^>]*transform="translate\(550 432\)"/);
  expect(account).toContain('class="bell"');
  expect(account).toContain('id="lock"');
  expect(account).not.toContain('id="deck"');
  expect(account).not.toContain("正在读取花园");
  expect(market).not.toContain('fetchpriority="high"');
  expect(html["index.html"]?.match(/fetchpriority="high"/g)).toHaveLength(1);
  expect(html["index.html"]).not.toMatch(/<a class="flower [^>]+ title=/);
  expect(market?.match(/class="column"/g)).toHaveLength(3);
  expect(html["account.html"]).toContain('id="pair"');
  expect(market?.match(/class="tag status" role="status"/g)).toHaveLength(
    catalog.length,
  );
  const detail = html["servers/bilibili.html"];
  if (!detail) throw Error("Missing detail");
  for (const page of [market, detail])
    expect(page).toContain('<search class="search">');
  for (const entry of catalog)
    expect(
      html[`servers/${entry.slug}.html`]?.match(/fetchpriority="high"/g),
    ).toHaveLength(1);
  expect(detail).toContain('class="tag status" role="status"');
  expect(detail).toContain('id="connect">');
  expect(detail.split('id="tool-plus"')).toHaveLength(2);
  expect(detail.split('href="#tool-plus"')).toHaveLength(
    catalog.find((entry) => entry.slug === "bilibili")!.tools.length + 1,
  );
  for (const entry of catalog)
    expect(
      html["servers/" + entry.slug + ".html"]?.match(/class="tool"/g),
    ).toHaveLength(entry.tools.length);
  for (const page of [...Object.values(html), consent])
    expect(page).not.toMatch(
      /<style\b|<script\b(?![^>]*\ssrc=)|\s(?:style|on\w+)=|submit_feedback/i,
    );
  expect(html["account.html"]).toContain("剪断接线");
  expect(consent).toContain('id="invalid" hidden');
  expect(consent).toContain('id="decision" role="status"');
  expect(Object.keys(toolTitles).sort()).toEqual(
    catalog.flatMap((e) => e.tools.map((t) => e.slug + "." + t.name)).sort(),
  );
  expect(market).toContain("tomato-novel.get_chapter 章节正文阅读 章节正文");
  expect(html["servers/tomato-novel.html"]).toContain(
    '<code>get_chapter</code><span class="zh">章节正文</span>',
  );
  expect(html["servers/tomato-novel.html"]).toContain(
    tools.find((tool) => tool.id === "tomato-novel.get_chapter")!.description,
  );
  expect(html["servers/tomato-novel.html"]).not.toContain(
    "阅读正文和插图，可按关键词定位片段或查看前后章。",
  );
  expect(market).not.toMatch(/class="rate"|命中|回源|Credits/);
  for (const entry of catalog)
    expect(html[`servers/${entry.slug}.html`]).toContain(
      `<h1>${title(entry)}</h1>`,
    );
});

it("preloads the same display font before CSS on public and consent pages", async () => {
  const build = await assets();
  const css = Buffer.from(
    [...build.files].find(([url]) => url.startsWith("/assets/style."))![1],
  ).toString();
  expect(css.match(/url\("[^"]*\/ink\.[^"]+\.png"\)/g)).toHaveLength(1);
  expect(css.match(/animation: none !important/g)).toHaveLength(1);
  const layers = [
    ":root {",
    ".hero {",
    "#wall {",
    "body.consent-page {",
    "body.space {",
  ];
  const offsets = layers.map((selector) => css.indexOf(selector));
  expect(offsets[0]).toBeGreaterThan(-1);
  expect(offsets).toEqual([...offsets].sort((a, b) => a - b));
  expect(css.match(/font-display: swap/g)).toHaveLength(2);
  expect(css).toMatch(
    /prefers-reduced-motion: reduce[^}]+\*::after[^}]+animation: none !important/,
  );
  expect(css).toMatch(/button > \.face\s*\{[^}]*position: absolute/);
  expect(css).toMatch(/\.cat,\s*\.cat:active\s*\{[^}]*opacity:\s*1/);
  expect(css).toMatch(
    /\.heart\s*\{[^}]*fill:\s*var\(--heart\)[^}]*stroke:\s*var\(--ink\)/,
  );
  expect(css).toContain("--heart: #d64170");
  expect(css).toContain("#garden:not([data-sized])");
  expect(css).not.toContain("#garden.solo");
  const font = css.match(/url\("([^"]+\.woff2)"\)/)![1];
  expect(build.files.has(font)).toBe(true);
  expect(generated).toBe(renderConsentPage(build.url));
  expect(errors).toEqual(renderErrorPages(build.url));
  for (const html of Object.values(errors)) {
    expect(html).toContain("这次没有接上");
    expect(html).not.toMatch(/<script|\{\{/);
  }
  const publicPages = await pages(build);
  expect(publicPages["account.html"]).toContain(
    'href="/account" aria-current="page"',
  );
  for (const html of [...Object.values(publicPages), generated]) {
    expect(html).toContain('name="theme-color" content="#fbf9ef"');
    expect(html).toContain("viewport-fit=cover");
    const preload = html.indexOf(
      '<link rel="preload" as="font" type="font/woff2" crossorigin href="' +
        font +
        '">',
    );
    expect(preload).toBeGreaterThan(0);
    expect(preload).toBeLessThan(html.indexOf('rel="stylesheet"'));
    for (const [, url = ""] of html.matchAll(
      /(?:src|href)="(\/[^"]+\.(?:js|css|woff2|svg|png))"/g,
    ))
      expect(build.files.has(url), url).toBe(true);
  }
});
