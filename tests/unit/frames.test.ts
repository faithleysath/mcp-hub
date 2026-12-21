import { it, expect, vi } from "vitest";
import { canvas } from "../../servers/bilibili/vision";
import { Reader } from "../../servers/bilibili/stream";
import { mediaServer } from "../../servers/bilibili/media";
vi.mock("../../servers/bilibili/jpeg", () => ({
  init: async () => {},
  unpack: async () => canvas(32, 16),
  pack: async () => Buffer.from("ffd8ffc0001108001000100301", "hex"),
}));
it("returns real atlas time and marks degraded frames after Range failure", async () => {
  vi.spyOn(Reader.prototype, "api").mockImplementation(async (path) => {
    if (path === "player/pagelist") return [{ duration: 90, cid: 1 }];
    if (path === "player/videoshot")
      return {
        index: [0, 0, 5, 15],
        img_x_len: 2,
        img_y_len: 1,
        img_x_size: 16,
        img_y_size: 16,
        image: ["test"],
      };
    throw Error("range unavailable");
  });
  vi.spyOn(Reader.prototype, "read").mockResolvedValue(Buffer.alloc(10));
  const app = mediaServer().listen(0, "127.0.0.1");
  try {
    await new Promise<void>((ok) => app.once("listening", ok));
    const port = (app.address() as any).port;
    const data = await (
      await fetch("http://127.0.0.1:" + port + "/internal/media", {
        method: "POST",
        body: JSON.stringify({
          tool: "frames",
          args: { video: "av123", timestamps: [6] },
        }),
      })
    ).json<any>();
    expect(data.structuredContent.source).toBe("videoshot_fallback");
    expect(data.structuredContent.frames[0].actual).toBe(5);
    expect(data.content[1].mimeType).toBe("image/jpeg");
  } finally {
    app.close();
    vi.restoreAllMocks();
  }
});
