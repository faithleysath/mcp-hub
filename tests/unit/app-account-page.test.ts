import { it, expect } from "vitest";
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
  expect(artifact("dist/style.css", css)).toEqual([]);

  const jsPath = [...build.files.keys()].find(
    (k) => k.endsWith(".js") && new TextDecoder().decode(build.files.get(k)!).includes("/api/me/apps/"),
  );
  expect(jsPath).toBeTruthy();
});
