import { createHash } from "node:crypto";
import { it, expect } from "vitest";
import { checkAssets, checkDocument, loadBuiltSite } from "../../scripts/build";
import { headers } from "../../shared/security";
import { catalog } from "../../catalog";
import { portalContracts } from "../../web/content/portal-contracts";

let loaded: ReturnType<typeof loadBuiltSite> | undefined;
const built = () => (loaded ??= loadBuiltSite());

it("rejects missing local resources, duplicate HTML ids and broken document invariants", () => {
  for (const [path, body] of [
    ["/servers/x.html", '<img src="../missing.svg">'],
    ["/authorize", '<script src="/main.js"></script>'],
    ["/assets/style.css", "url('font.woff2?v=1')"],
  ] as const)
    expect(() => checkAssets(path, body, new Set())).toThrow("missing asset");
  expect(() =>
    checkAssets("/x.html", '<div id="dup"></div><p id="dup"></p>', new Set()),
  ).toThrow("duplicate id dup");
  expect(() =>
    checkDocument(
      "/x.html",
      '<html lang="zh-CN"><link rel="stylesheet" href="/a.css"></html>',
      "/assets/font.woff2",
      "page",
    ),
  ).toThrow("preload");
  expect(() =>
    checkDocument("/auth/github", '<html lang="zh-CN"><script>', "", "error"),
  ).toThrow("forbidden");
  expect(() =>
    checkDocument(
      "/authorize",
      '<html lang="zh-CN">',
      "/assets/f.woff2",
      "consent",
    ),
  ).toThrow("preload");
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
  const { build } = await built();
  for (const [url, bytes] of build.files) {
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

it("projects exactly the published service JSON assets byte for byte", async () => {
  const { build } = await built();
  const assets = portalContracts(build.discovery);
  expect(assets.map((a) => a.name).sort()).toEqual(
    catalog.map((e) => e.slug + ".json").sort(),
  );
  for (const { name, data } of assets) {
    const bytes = build.files.get(build.url("/" + name));
    expect(new TextDecoder().decode(bytes)).toBe(JSON.stringify(data));
  }
});

it("serves only the current service contracts and keeps browser bundles client-only", async () => {
  const { build, site } = await built();
  expect(() => build.url("/missing")).toThrow();
  for (const logical of [
    "/files/0.svg",
    "/files/bricolage-grotesque-latin-wght-normal.woff2",
  ]) {
    expect(build.files.has(build.url(logical)), logical).toBe(true);
  }
  const scripts = [...build.files].filter(([path]) => path.endsWith(".js"));
  expect(scripts.length).toBeGreaterThan(0);
  for (const [, bytes] of scripts)
    expect(Buffer.from(bytes).toString()).not.toMatch(
      /jsx-runtime|react-dom|preact|svelte|vue\.runtime/i,
    );
  for (const entry of catalog) {
    const html = site["servers/" + entry.slug + ".html"];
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
