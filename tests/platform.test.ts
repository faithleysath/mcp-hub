import { DatabaseSync } from "node:sqlite";
import { it, expect, vi } from "vitest";
import { UserDO } from "../apps/gateway";
import {
  mounts,
  readPack,
  resolveTools,
} from "../apps/gateway/platform/registry";
import { authenticatedRpc } from "../apps/gateway/platform/mounts";
import { catalog } from "../catalog";

it("shares both atomic windows across clients without scheduling work", async () => {
  const db = new DatabaseSync(":memory:");
  const storage = {
    transactionSync: (fn: () => unknown) => fn(),
    sql: {
      exec(q: string, ...args: string[]) {
        const rows = db.prepare(q).all(...args);
        return { toArray: () => rows };
      },
    },
  };
  const obj = new UserDO({ storage } as unknown as DurableObjectState);
  const clock = vi.spyOn(Date, "now");
  try {
    for (let i = 0; i < 6; i++) {
      clock.mockReturnValue(120000 + i * 10000);
      const results = await Promise.all(
        Array.from({ length: 250 }, async (_, n) =>
          (
            await obj.fetch(
              new Request("https://user/", {
                method: "POST",
                body: JSON.stringify({ charge: true, client: n % 3 }),
              }),
            )
          ).json<{ allowed: boolean }>(),
        ),
      );
      expect(results.filter((x) => x.allowed)).toHaveLength(i === 5 ? 0 : 240);
    }
  } finally {
    clock.mockRestore();
  }
});
it("uses the same fixed mount for listing and execution even when catalog grows", async () => {
  const invoke = vi.fn();
  const pack = await readPack(
    {
      DB: { prepare: () => ({ bind: () => ({ first: async () => null }) }) },
    } as any,
    "user",
  );
  const tools = resolveTools(
    mounts.find((m) => m.key === "pack")!,
    pack.tools,
  );
  const rpc = async (method: string, name?: string) =>
    (
      await authenticatedRpc(
        new Request("https://local", {
          method: "POST",
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method,
            params: { name },
          }),
        }),
        tools,
        invoke,
      )
    ).json<any>();
  catalog.push({ ...catalog[0], slug: "new" });
  try {
    expect(
      (await rpc("tools/list")).result.tools.map((x: any) => x.name),
    ).toEqual([
      "tomato_novel__get_hot_search",
      "tomato_novel__get_book_detail",
      "bilibili__bili_hot_search",
      "bilibili__bili_video",
      "netease_music__netease_search",
    ]);
    for (const name of [
      "new__get_hot_search",
      "submit_feedback",
      "run_code",
      "bilibili__bili_frames",
      "tomato_novel__search_works",
    ])
      expect((await rpc("tools/call", name)).error).toBeTruthy();
    expect(invoke).not.toHaveBeenCalled();
  } finally {
    catalog.pop();
  }
});
