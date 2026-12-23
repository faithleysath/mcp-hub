import { toToolSchema } from "../../shared/mcp";
import { it, expect, vi } from "vitest";
import { Ajv2020 } from "ajv/dist/2020.js";
import { tools } from "../../servers/bilibili/tools";
const schemas = tools.map(toToolSchema);
import { mediaCall } from "../../gateway/features/media";
import { Bill } from "../../gateway/policy/credits";
import { settings } from "../../shared/policy";
import { creditDB } from "./credit-fixture";
import { strip } from "../../gateway/codemode";
import type { Env } from "../../gateway/env";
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
    const localFetch = fetch;
    vi.stubGlobal("fetch", (_: string, init: RequestInit) =>
      localFetch("http://127.0.0.1:" + port + "/internal/media", init),
    );
    const env = {
      LEDGER: {
        idFromName: () => 1,
        get: () => ({ fetch: () => Response.json({ ok: true }) }),
      },
    } as unknown as Env;
    for (const tool of ["frames", "overview"] as const) {
      const args =
        tool === "frames"
          ? { video: "av123", timestamps: [6] }
          : { video: "av123" };
      const { result: data } = await (
        await mediaCall(
          env,
          1,
          tool,
          args,
          new Bill(creditDB(), { ipHash: "ip" }, settings.parse({})),
          new AbortController().signal,
        )
      ).json<any>();
      expect(data.structuredContent).toEqual(JSON.parse(data.content[0].text));
      const schema = schemas.find(
        (s) => s.name === "get_" + tool,
      )!.outputSchema;
      const validate = new Ajv2020({ strict: false }).compile(schema);
      expect(
        validate(data.structuredContent),
        JSON.stringify(validate.errors),
      ).toBe(true);
      if (tool === "frames") {
        expect(data.structuredContent.source).toBe("videoshot_fallback");
        expect(data.structuredContent.frames[0].actual).toBe(5);
      }
      const images: any[] = [];
      expect(JSON.parse(strip(data, images))).toEqual({
        ...data.structuredContent,
        images: [{ kind: "image", index: 0, mimeType: "image/jpeg" }],
      });
      expect(images).toEqual([data.content[1]]);
    }
  } finally {
    vi.unstubAllGlobals();
    app.close();
    vi.restoreAllMocks();
  }
});
