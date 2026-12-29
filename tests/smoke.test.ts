import { services } from "../shared/services";
import { it, expect, vi } from "vitest";
import { smoke } from "../scripts/smoke";
it("checks all anonymous challenges, public HTML and download isolation", async ({
  onTestFinished,
}) => {
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  const asset = "/assets/main.0123456789abcdef.js";
  const rejected: string[] = [];
  const challenged: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const { hostname, pathname } = new URL(url);
    if (pathname === "/health") return Response.json({ ok: true });
    if (hostname === "dl.test") {
      rejected.push(pathname);
      return new Response(null, { status: 404 });
    }
    if (init?.method === "POST") {
      challenged.push(pathname);
      expect(new Headers(init.headers).has("Authorization")).toBe(false);
      return new Response(null, {
        status: 401,
        headers: {
          "WWW-Authenticate":
            'Bearer resource_metadata="https://mcp.isok.dev/.well-known/oauth-protected-resource' +
            pathname +
            '", scope="mcp:use"',
        },
      });
    }
    return new Response(`<main><script src="${asset}"></script>`);
  });
  await smoke("https://hub.test", "https://dl.test");
  expect(rejected).toContain(asset);
  expect(challenged.sort()).toEqual(
    ["/mcp", ...services.map((s) => "/mcp/" + s.slug)].sort(),
  );
  vi.stubGlobal("fetch", async () =>
    Response.json({ ok: true }, { status: 503 }),
  );
  await expect(smoke("https://hub.test", "https://dl.test")).rejects.toThrow();
});
