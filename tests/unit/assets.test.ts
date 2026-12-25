import { createHash } from "node:crypto";
import { it, expect } from "vitest";
import { assets, pages, checkAssets } from "../../scripts/build";
import { headers } from "../../shared/security";
import { consent } from "../../web/pages/consent";
import { consent as generated } from "#oauth-consent";
import { catalog } from "../../catalog";
import { toolTitles } from "../../web/copy/tool-titles.zh-CN";
import { title } from "../../web/components";

it("rejects missing local resources in pages, consent and CSS", () => {
  for (const [path, body] of [
    ["/servers/x.html", '<img src="../missing.svg">'],
    ["/authorize", '<script src="/main.js"></script>'],
    ["/assets/style.css", "url('font.woff2?v=1')"],
  ])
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

it("keeps pricing off the market and preserves service titles", async () => {
  const html = await pages(await assets());
  const market = html["servers/index.html"];
  expect(html["index.html"]).toContain("服务状态待核对");
  expect(html["account.html"]).toContain('id="garden"');
  expect(html["account.html"]).toContain('id="pair"');
  expect(market.match(/class="tag status">待核对/g)).toHaveLength(
    catalog.length,
  );
  const detail = html["servers/bilibili.html"];
  expect(detail).toContain('id="connect" disabled');
  for (const entry of catalog)
    expect(
      html["servers/" + entry.slug + ".html"].match(/class="tool"/g),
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
  expect(market).toContain(
    "tomato-novel.get_chapter_content Chapter content 章节正文",
  );
  expect(html["servers/tomato-novel.html"]).toContain(
    "<b>get_chapter_content</b><span>章节正文</span>",
  );
  expect(html["servers/tomato-novel.html"]).toContain(
    "阅读正文和插图，可按关键词定位片段或查看前后章。",
  );
  expect(market).not.toMatch(/class="rate"|命中|回源|Credits/);
  for (const entry of catalog)
    expect(html[`servers/${entry.slug}.html`]).toContain(
      `<h1>${title(entry)}</h1>`,
    );
});

it("preloads the same optional font before CSS on public and consent pages", async () => {
  const build = await assets();
  const css = Buffer.from(
    [...build.files].find(([url]) => url.startsWith("/assets/style."))![1],
  ).toString();
  expect(css).toContain("font-display: optional");
  expect(css).toMatch(
    /prefers-reduced-motion: reduce[^}]+\*::after[^}]+animation: none !important/,
  );
  expect(css).toMatch(/button > \.face\s*\{[^}]*position: absolute/);
  const font = css.match(/url\("([^"]+\.woff2)"\)/)![1];
  expect(build.files.has(font)).toBe(true);
  expect(generated).toBe(build.render(consent));
  const publicPages = await pages(build);
  expect(publicPages["account.html"]).toContain(
    'href="/account" aria-current="page"',
  );
  for (const html of [...Object.values(publicPages), generated]) {
    const preload = html.indexOf(
      '<link rel="preload" as="font" type="font/woff2" crossorigin href="' +
        font +
        '">',
    );
    expect(preload).toBeGreaterThan(0);
    expect(preload).toBeLessThan(html.indexOf('rel="stylesheet"'));
    for (const [, url] of html.matchAll(
      /(?:src|href)="(\/[^"]+\.(?:js|css|woff2|svg|png))"/g,
    ))
      expect(build.files.has(url), url).toBe(true);
  }
});
