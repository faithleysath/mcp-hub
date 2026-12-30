import { services } from "../shared/services";
import { it, expect, vi } from "vitest";
import { smoke } from "../scripts/smoke";

it("checks all anonymous challenges, public HTML, main JS asset and download isolation against custom base", async ({
  onTestFinished,
}) => {
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  const asset = "/assets/main.0123456789abcdef.js";
  const mockSite = (
    scriptResponse: () => Response,
    record?: {
      rejected: string[];
      challenged: string[];
      fetchedAssets: string[];
    },
  ) =>
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const { origin, hostname, pathname } = new URL(url);
      if (pathname === "/health") return Response.json({ ok: true });
      if (hostname === "dl.test") {
        record?.rejected.push(pathname);
        return new Response(null, { status: 404 });
      }
      if (pathname === asset) {
        record?.fetchedAssets.push(url);
        return scriptResponse();
      }
      if (init?.method === "POST") {
        record?.challenged.push(pathname);
        expect(new Headers(init.headers).has("Authorization")).toBe(false);
        return new Response(null, {
          status: 401,
          headers: {
            "WWW-Authenticate": `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource${pathname}", scope="mcp:use"`,
          },
        });
      }
      return new Response(`<main><script src="${asset}"></script>`);
    });

  const record = { rejected: [], challenged: [], fetchedAssets: [] };
  mockSite(
    () =>
      new Response("export {};", {
        status: 200,
        headers: { "Content-Type": "text/javascript; charset=utf-8" },
      }),
    record,
  );
  await smoke("https://hub.test", "https://dl.test");
  expect(record.fetchedAssets).toEqual(["https://hub.test" + asset]);
  expect(record.rejected).toContain(asset);
  expect(record.challenged.sort()).toEqual(
    ["/mcp", ...services.map((s) => "/mcp/" + s.slug)].sort(),
  );

  // Override only the script response on the full passing fixture so failures must point to the script asset.
  for (const [status, contentType] of [
    [404, "application/javascript"],
    [200, "text/html"],
    [200, "application/javascript-x"],
  ] as const) {
    mockSite(
      () =>
        new Response("", {
          status,
          headers: { "Content-Type": contentType },
        }),
    );
    await expect(smoke("https://hub.test", "https://dl.test")).rejects.toThrow(
      asset,
    );
  }
  vi.stubGlobal("fetch", async () =>
    Response.json({ ok: true }, { status: 503 }),
  );
  await expect(smoke("https://hub.test", "https://dl.test")).rejects.toThrow();
});
