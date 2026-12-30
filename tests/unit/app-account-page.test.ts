import { services } from "../../shared/services";
import { it, expect } from "vitest";
import { assets, pages } from "../../scripts/build";
import { artifact } from "../../scripts/lint";

it("renders the account modal according to service capabilities with zero demo markup or inline code", async () => {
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
  expect(tomato).toContain('class="tag status" role="status"');
  expect(html["index.html"]).not.toContain("仅向可信客户端授权");
  expect(tomato).not.toContain('id="demo"');
  expect(tomato).not.toContain("填入示例");
  expect(tomato).not.toContain("demo_only");
  expect(artifact("dist/servers/tomato-novel.html", tomato)).toEqual([]);

  for (const service of services) {
    const { slug } = service;
    const page = html[`servers/${slug}.html`]!;
    expect(page).toContain('class="tag status" role="status"');
    for (const id of ["manage", "open-account"])
      expect(page.includes('id="' + id + '"')).toBe("account" in service);
  }

  const cssPath = [...build.files.keys()].find((k) => k.endsWith(".css"))!;
  const css = new TextDecoder().decode(build.files.get(cssPath)!);
  expect(css).toContain("#manage .qr > svg");
  expect(css.match(/#manage \.scan-intro (?:> )?svg\s*\{[^}]*\}/g)).toEqual([
    expect.stringMatching(
      /^#manage \.scan-intro > svg\s*\{\s*display: block;\s*width: 158px;\s*margin: 26px auto 24px;/,
    ),
  ]);
  expect(css).toContain("#manage .seam::before");
  expect(css).toContain("#manage .seam::after");
  expect(tomato).toContain('<span id="app-name">番茄小说</span>');
  expect(tomato).toContain('id="scan-art"');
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
