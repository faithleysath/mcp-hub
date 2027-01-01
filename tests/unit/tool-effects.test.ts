import { expect, it, vi } from "vitest";
import { fixture } from "./db";
import { migrations } from "../migrations";
import { catalog } from "../../catalog";
import { adapters } from "../../gateway/adapters";
import type { Env } from "../../gateway/router";
import { protocol, modern } from "../../gateway/mcp/protocol";
import { scope } from "../../gateway/mcp/scope";
import type { ToolDef } from "../../shared/mcp";
import { handlers } from "../../servers/netease-music/tools/handlers";
import type { NeteaseContext } from "../../servers/netease-music/ports";
import { executeTomatoTool } from "../../servers/tomato-novel/tools/handlers";
import { registerServices } from "../../service-manifests";
const manifests = registerServices();

function hints(slug: keyof typeof manifests, name: string) {
  const def = manifests[slug].tools.find((t) => t.name === name)!;
  const endpoint = catalog.find((t) => t.slug === slug)!;
  const { tools } = protocol(endpoint, modern).control(
    "tools/list",
    scope(),
  ) as { tools: Pick<ToolDef, "name" | "annotations">[] };
  const wire = tools.find((t) => t.name === name)!;
  expect(wire.annotations).toEqual(def.annotations);
  return wire.annotations;
}
it("limits recent history to self and declares cross-account profile reads", async () => {
  const request = vi.fn(async (_endpoint: string, _args: { uid?: string }) => ({
    weekData: [],
    allData: [],
    data: { list: [] },
  }));
  const ctx = {
    user: { id: "3", api: { request } },
    signal: AbortSignal.timeout(5000),
  } as unknown as NeteaseContext;
  const name = "get_listening_history";
  const def = manifests["netease-music"].tools.find((t) => t.name === name)!;
  const run = async (args: object) =>
    handlers[name](def.inputSchemaObj.parse(args), ctx);
  await expect(run({ view: "recent_tracks", uid: "4" })).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
  await run({ view: "top_all" });
  expect(request.mock.calls.at(-1)?.slice(0, 2)).toEqual([
    "history",
    { uid: "3", type: 0 },
  ]);
  const other = { view: "profile", uid: "4", scope: "top_week" } as const;
  await run(other);
  expect(request.mock.calls.at(-1)?.slice(0, 2)).toEqual([
    "history",
    { uid: "4", type: 1 },
  ]);
  expect(hints("netease-music", name).openWorldHint).toBe(true);
  request.mockRejectedValueOnce(Error("platform denied"));
  await expect(run(other)).rejects.toThrow("platform denied");
});
function setup() {
  const { DB, db } = fixture();
  const objects = new Map<string, Uint8Array<ArrayBuffer>>();
  const env = {
    DB,
    FILES: {
      put: async (k: string, b: Uint8Array<ArrayBuffer>) => {
        objects.set(k, b);
        return { etag: "fixture", size: b.length };
      },
      delete: async (keys: string | string[]) => {
        for (const key of [keys].flat()) objects.delete(key);
      },
      head: async (k: string) =>
        objects.has(k)
          ? { size: objects.get(k)!.length, etag: "fixture" }
          : null,
      get: async (k: string, { range }: any) => {
        const b = objects.get(k)!;
        return new Response(
          range ? b.slice(range.offset, range.offset + range.length) : b,
        );
      },
    },
    AUTH_PERIMETER: { limit: async () => ({ success: true }) },
    ASSETS: { fetch: vi.fn(async () => new Response("portal")) },
    R2_ACCOUNT_ID: "a".repeat(32),
    R2_ACCESS_KEY_ID: "fixture",
    R2_SECRET_ACCESS_KEY: "fixture",
  } as unknown as Env;
  async function call(tool: string, args: object) {
    const res = await adapters.files({
      signal: new AbortController().signal,
      env,
      id: 1,
      tool,
      data: { params: { arguments: args } },
    } as any);
    const { result } = await res.json<any>();
    return result.structuredContent ?? JSON.parse(result.content[0].text);
  }

  return { call, db };
}
it("update_file replaces metadata and appends a → ab → abb", async () => {
  const { call, db } = setup();
  const {
    file: { file_id },
  } = await call("put_file", { name: "a.txt", content: "a" });
  const read = () => call("get_file", { file_id, mode: "text" });

  try {
    expect((await read()).file.name).toBe("a.txt");
    await call("update_file", { file_id, name: "b.md" });
    expect((await read()).file.name).toBe("b.md");
    for (const text of ["a", "ab", "abb"]) {
      expect((await read()).text).toBe(text);
      if (text !== "abb")
        await call("update_file", { file_id, append_text: "b" });
    }
    expect(hints("files", "update_file")).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
    });
  } finally {
    db.close();
  }
});
it.each(["put_progress", "update_shelf"] as const)(
  "%s refreshes business time for identical arguments",
  async (name) => {
    const { db, DB } = fixture();
    db.exec(migrations("TOMATO_DB").join("\n"));
    let now = 1700000000000;
    const write = vi.fn(async () => ({ trace: [] }));
    const ctx = {
      db: DB,
      api: { usr: { progressUpload: write, shelfWrite: write }, pub: {} },
      signal: AbortSignal.timeout(5000),
      now: () => now,
      wakeArchive: async () => {},
    } as unknown as Parameters<typeof executeTomatoTool>[2];
    const book_id = "7123456789012345678";
    const progress = name === "put_progress";

    const args = progress
      ? { book_id, item_id: "7123456789012345679", paragraph_id: 1 }
      : { action: "add", book_ids: [book_id] };
    const def = manifests["tomato-novel"].tools
      .filter((t) => t.name === "put_progress" || t.name === "update_shelf")
      .find((t) => t.name === name)!;
    const run = (input: object) =>
      executeTomatoTool(name, def.inputSchemaObj.parse(input), ctx);
    const sql = progress
      ? "SELECT read_timestamp_ms AS stamp FROM tomato_progress WHERE book_id=?"
      : "SELECT modify_time AS stamp FROM tomato_shelf WHERE book_id=?";

    try {
      const stamp = () => DB.prepare(sql).bind(book_id).first("stamp");
      expect(await stamp()).toBeNull();
      now += 1000;
      await run(args);
      const first = await stamp();
      expect(first).toBeTypeOf("number");
      now += 1000;
      await run(args);
      expect(await stamp()).toBeGreaterThan(Number(first));
      expect(write).toHaveBeenCalledTimes(2);
      const annotations = hints("tomato-novel", name);
      expect(annotations).toMatchObject({
        readOnlyHint: false,
        idempotentHint: false,
      });
      if (!progress) {
        const membership = () =>
          DB.prepare("SELECT in_shelf FROM tomato_shelf WHERE book_id=?")
            .bind(book_id)
            .first("in_shelf");
        expect(await membership()).toBe(1);
        await run({ action: "remove", book_ids: [book_id] });
        expect(await membership()).toBe(0);
        expect(annotations.destructiveHint).toBe(true);
      }
    } finally {
      db.close();
    }
  },
);
