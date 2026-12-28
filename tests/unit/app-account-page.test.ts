import { it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { assets, pages } from "../../scripts/build";
import { artifact } from "../../scripts/lint";

it("renders the account modal only on tomato detail with zero demo markup or inline code", async () => {
  const build = await assets();
  const html = await pages(build);
  const tomato = html["servers/tomato-novel.html"]!;
  expect(tomato).toContain('id="open-account"');
  expect(tomato).toContain("管理应用账号");
  expect(tomato).toContain('id="manage"');
  expect(tomato).toContain('aria-describedby="app-name"');
  expect(tomato).toContain('role="alert"');
  expect(tomato).toContain('data-cat-url="/assets/cat.');
  expect(tomato).not.toContain('id="hint"');
  expect(html["index.html"]).not.toContain("仅向可信客户端授权");
  expect(tomato).not.toContain('id="demo"');
  expect(tomato).not.toContain("填入示例");
  expect(tomato).not.toContain("demo_only");
  expect(artifact("dist/servers/tomato-novel.html", tomato)).toEqual([]);

  for (const slug of ["bilibili", "netease-music", "ai", "files"]) {
    const page = html[`servers/${slug}.html`]!;
    expect(page).not.toContain('id="manage"');
    expect(page).not.toContain('id="open-account"');
  }

  const cssPath = [...build.files.keys()].find((k) => k.endsWith(".css"))!;
  const css = new TextDecoder().decode(build.files.get(cssPath)!);
  expect(css).toContain("#manage .qr-paper");
  expect(css).not.toContain("#demo");
  expect(css).not.toContain("#hint");
  expect(artifact("dist/style.css", css)).toEqual([]);

  const jsPath = [...build.files.keys()].find(
    (k) =>
      k.endsWith(".js") &&
      new TextDecoder().decode(build.files.get(k)!).includes("/api/me/apps/"),
  );
  expect(jsPath).toBeTruthy();
});

it("matches prototype verify inert state, stale QR shape-rendering, and single tab focus", async () => {
  const build = await assets();
  const cssPath = [...build.files.keys()].find((k) => k.endsWith(".css"))!;
  const css = new TextDecoder().decode(build.files.get(cssPath)!);
  expect(css).toMatch(
    /#manage \.qr-paper\.stale > svg\s*\{[^}]*shape-rendering:\s*auto[^}]*\}/,
  );

  const src = readFileSync("web/client/app-account.ts", "utf8");
  expect(src).toContain("danger.inert = true;");
  expect(src).toContain("unlink.disabled = true;");
  expect(src).toContain("danger.inert = false;");
  expect(src).toContain("unlink.disabled = false;");
  const focusExpr = "$(`#tab-${key}`, box)?.focus({ preventScroll: true });";
  expect(src.split(focusExpr).length - 1).toBe(1);
});
