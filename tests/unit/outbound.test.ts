import { it, vi, expect } from "vitest";
import { Readable } from "node:stream";
import { client } from "../../servers/bilibili/upstream/client";
import { Dependencies } from "../../servers/bilibili/upstream/cache";
const starts = vi.hoisted(() => [] as [string, number][]);
vi.mock("node:https", () => ({
  get: (url: string, _: unknown, reply: (r: unknown) => void) => {
    const path = new URL(url).pathname;
    starts.push([path, Date.now()]);
    const img = "https://example.org/" + "a".repeat(32) + ".png";
    const data = {
      b_3: "a",
      b_4: "b",
      wbi_img: { img_url: img, sub_url: img },
      View: { aid: 1 },
    };
    reply(
      Object.assign(
        Readable.from([Buffer.from(JSON.stringify({ code: 0, data }))]),
        { statusCode: 200, headers: {} },
      ),
    );
    return { on: vi.fn() };
  },
}));
it("spaces cold session, refresh and normal HTTPS starts together", async ({
  onTestFinished,
}) => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  for (const round of [0, 1]) {
    const api = client(new Dependencies());
    const calls = Promise.all(
      [1, 2].map((aid) =>
        api(
          "/x/web-interface/wbi/view/detail",
          { aid: aid + round * 2 },
          new AbortController().signal,
        ),
      ),
    );
    await vi.advanceTimersByTimeAsync(2000);
    await calls;
    await vi.advanceTimersByTimeAsync(21600001);
  }
  expect(starts.map(([path]) => path.split("/").at(-1))).toEqual([
    "spi",
    "nav",
    "detail",
    "detail",
    "spi",
    "nav",
    "detail",
    "detail",
  ]);
  for (let i = 1; i < starts.length; i++)
    expect(starts[i][1] - starts[i - 1][1]).toBeGreaterThanOrEqual(350);
});
