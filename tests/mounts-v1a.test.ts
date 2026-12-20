import { it, expect, vi } from "vitest";
import { mounts, resolveTools } from "../apps/gateway/platform/registry";
import { authenticatedRpc } from "../apps/gateway/platform/mounts";
import index from "../build/discovery.json";

it.each([
  ["tomato-novel", 27],
  ["bilibili", 15],
  ["netease-music", 9],
  ["pack", 2],
] as const)(
  "lists and dispatches only authorized %s tools",
  async (key, count) => {
    const mount = mounts.find((m) => m.key === key)!;
    const selected = [
      "tomato_novel__search_works",
      "netease_music__netease_charts",
    ];
    const tools = resolveTools(mount, selected);
    const invoke = vi.fn(async () => Response.json({ ok: true }));
    const rpc = async (method: string, name?: string) =>
      (
        await authenticatedRpc(
          new Request("https://mcp.isok.dev" + mount.path, {
            method: "POST",
            body: JSON.stringify({
              id: 1,
              jsonrpc: "2.0",
              method,
              params: { name },
            }),
          }),
          tools,
          invoke,
        )
      ).json<any>();
    const names = (await rpc("tools/list")).result.tools.map(
      (t: any) => t.name,
    );
    expect(names).toHaveLength(count);
    expect(names).toEqual(
      key === "pack"
        ? selected
        : index.filter((t) => t.service === key).map((t) => t.name),
    );
    for (const name of names)
      expect((await rpc("tools/call", name)).ok).toBe(true);
    for (const name of [
      "run_code",
      "submit_feedback",
      "bilibili__bili_search",
      key === "bilibili" ? "search_works" : "bili_search",
    ])
      expect((await rpc("tools/call", name)).error).toBeTruthy();
    expect(invoke).toHaveBeenCalledTimes(count);
  },
);
