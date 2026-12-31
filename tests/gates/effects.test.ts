import { expect, it, vi } from "vitest";
import { fixture } from "../unit/db";
import { migrations } from "../migrations";
import { catalog } from "../../catalog";
import { adapters } from "../../gateway/adapters";
import type { Env } from "../../gateway/router";
import { protocol, modern } from "../../gateway/mcp/protocol";
import { scope } from "../../gateway/mcp/scope";
import { hub } from "../../shared/tools";
import type { ToolDef } from "../../shared/mcp";
import { handlers } from "../../servers/netease-music/tools/handlers";
import type { NeteaseContext } from "../../servers/netease-music/ports";
import { executeTomatoTool } from "../../servers/tomato-novel/tools/handlers";
import { manifests } from "../../scripts/catalog";
import { checkEffect, observe, checkRoot } from "../../scripts/review/effects";
import { decide, project } from "../../scripts/review/copy";

function list(entry: Parameters<typeof protocol>[0]) {
  return (
    protocol(entry, modern).control("tools/list", scope()) as {
      tools: Pick<ToolDef, "name" | "annotations">[];
    }
  ).tools;
}
it("checks both live root surfaces", () => {
  checkRoot(list(hub));
  checkRoot(hub.tools);
});

it("accepts only the ordered two- and four-tool root contracts", () => {
  const read = {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  };
  const root = [
    { name: "search_tools", annotations: read },
    {
      name: "run_code",
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    { name: "inspect_calls", annotations: { ...read } },
    {
      name: "report_andon",
      annotations: {
        ...read,
        readOnlyHint: false,
        idempotentHint: false,
      },
    },
  ];
  const reject = (tools: Parameters<typeof checkRoot>[0]) =>
    expect(() => checkRoot(tools)).toThrow(/input-mismatch/);
  reject([]);
  for (const tools of [root.slice(0, 2), root]) {
    checkRoot(tools);
    reject([...tools, { ...root[0]!, name: "extra" }]);
    for (const [i, tool] of tools.entries()) {
      reject(tools.toSpliced(i, 1));
      const replace = (annotations: unknown) =>
        reject([
          ...tools.slice(0, i),
          { ...tool, annotations },
          ...tools.slice(i + 1),
        ]);
      replace(undefined);
      replace({ ...tool.annotations, extra: false });
      for (const [key, value] of Object.entries(tool.annotations)) {
        replace({ ...tool.annotations, [key]: !value });
        const missing = { ...tool.annotations };
        Reflect.deleteProperty(missing, key);
        replace(missing);
      }
      for (let j = i + 1; j < tools.length; j++)
        reject(tools.with(i, tools[j]!).with(j, tool));
    }
  }
});
async function bind<T>(
  slug: keyof typeof manifests,
  name: string,
  branch: string,
  invoke: (name: string, args: any) => Promise<T>,
  args: object,
) {
  const def = manifests[slug].tools.find((t) => t.name === name)!;
  const wire = list(catalog.find((t) => t.slug === slug)!).find(
    (t) => t.name === name,
  )!;
  const id = slug + "." + name;
  const obs = await observe({ ...def, id }, wire, branch, (n) =>
    invoke(n, def.inputSchemaObj.parse(args)),
  );
  return {
    obs,
    check(patch: Partial<ToolDef["annotations"]> = {}) {
      const annotations = { ...def.annotations, ...patch };
      const conflicts = checkEffect(
        { ...def, id, annotations },
        { ...wire, annotations },
        obs.evidence(),
      );
      const result = decide(
        { scores: [{ id, P: 5, U: 5, B: 5, A: 5, C: 5, K: 5 }], findings: [] },
        { targets: [id], group: { tools: [project(def, id)] } },
        conflicts,
      );
      if (conflicts.length)
        expect(result).toMatchObject({
          verdict: "FAIL",
          grades: [{ id, B: 1 }],
          blocks: [
            expect.objectContaining({ id, rule: "annotation_contradiction" }),
          ],
        });
      return conflicts.map((c) => c.hint);
    },
  };
}

it("Wave 2 restricts recent history to self and observes an external profile at the history port", async () => {
  const request = vi.fn(async (_endpoint: string, _args: { uid?: string }) => ({
    weekData: [],
    allData: [],
    data: { list: [] },
  }));
  const ctx = {
    user: { id: "3", api: { request } },
    signal: AbortSignal.timeout(5000),
  } as unknown as NeteaseContext;
  const run = async (name: string, args: any) => {
    await handlers[name as "get_listening_history"](args, ctx);
    return request.mock.calls.at(-1)!;
  };
  const scenario = (args: object) =>
    bind("netease-music", "get_listening_history", "profile", run, args);
  const recent = await scenario({ view: "recent_tracks", uid: "4" });
  await expect(recent.obs.entity("3", () => undefined)).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
  const own = await scenario({ view: "top_all" });
  await own.obs.entity("3", ([endpoint, input]) => {
    expect([endpoint, input]).toEqual(["history", { uid: "3", type: 0 }]);
    return input.uid;
  });
  expect(own.check()).toEqual([]);
  expect(own.obs.evidence().covered).not.toContain("openWorldHint");
  expect(() => recent.check()).toThrow(/review\/evidence-missing/);
  const other = await scenario({
    view: "profile",
    uid: "4",
    scope: "top_week",
  });
  await other.obs.entity("3", ([endpoint, input]) => {
    expect([endpoint, input]).toEqual(["history", { uid: "4", type: 1 }]);
    return input.uid;
  });
  expect(other.check()).toEqual([]);
  expect(other.obs.evidence().covered).toContain("openWorldHint");
  expect(other.check({ openWorldHint: false })).toEqual(["openWorldHint"]);
  request.mockRejectedValueOnce(Error("platform denied"));
  await expect(other.obs.entity("3", () => undefined)).rejects.toThrow(
    "platform denied",
  );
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
  const rename = await bind("files", "update_file", "rename", call, {
    file_id,
    name: "b.md",
  });
  await rename.obs.replace(async () => (await read()).file.name);
  expect(rename.check()).toEqual([]);
  expect(rename.check({ destructiveHint: false })).toEqual(["destructiveHint"]);
  expect(rename.check({ readOnlyHint: true })).toEqual(["readOnlyHint"]);
  const append = await bind("files", "update_file", "append", call, {
    file_id,
    append_text: "b",
  });
  const values: string[] = [];
  await append.obs.repeat(async () => {
    const { text } = await read();
    values.push(text);
    return text;
  });
  expect(values).toEqual(["a", "ab", "abb"]);
  expect(append.check()).toEqual([]);
  expect(append.obs.evidence().covered).toContain("idempotentHint");
  expect(append.check({ openWorldHint: true })).toEqual([]);
  expect(append.check({ idempotentHint: true })).toEqual(["idempotentHint"]);
  db.close();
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
    const scenario = await bind(
      "tomato-novel",
      name,
      "refresh",
      async (n, args) => {
        now += 1000;
        return executeTomatoTool(n as typeof name, args, ctx);
      },
      progress
        ? { book_id, item_id: "7123456789012345679", paragraph_id: 1 }
        : { action: "add", book_ids: [book_id] },
    );
    const sql = progress
      ? "SELECT read_timestamp_ms AS stamp FROM tomato_progress WHERE book_id=?"
      : "SELECT modify_time AS stamp FROM tomato_shelf WHERE book_id=?";
    await scenario.obs.repeat(async () =>
      DB.prepare(sql).bind(book_id).first("stamp"),
    );
    expect(write).toHaveBeenCalledTimes(2);
    expect(scenario.check()).toEqual([]);
    expect(scenario.check({ idempotentHint: true })).toEqual([
      "idempotentHint",
    ]);
    if (name === "update_shelf") {
      expect(scenario.obs.evidence().covered).not.toContain("destructiveHint");
      const remove = await bind(
        "tomato-novel",
        name,
        "remove",
        (n, args) => executeTomatoTool(n as typeof name, args, ctx),
        { action: "remove", book_ids: [book_id] },
      );
      const membership: string[] = [];
      await remove.obs.replace(async () => {
        const value = await DB.prepare(
          "SELECT in_shelf FROM tomato_shelf WHERE book_id=?",
        )
          .bind(book_id)
          .first("in_shelf");
        membership.push(String(value));
        return String(value);
      });
      expect(membership).toEqual(["1", "0"]);
      expect(remove.obs.evidence().covered).toContain("destructiveHint");
      expect(remove.check()).toEqual([]);
      expect(remove.check({ destructiveHint: false })).toEqual([
        "destructiveHint",
      ]);
    }
    db.close();
  },
);
