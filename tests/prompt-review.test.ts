import { it, expect, vi } from "vitest";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  type PathLike,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CONCURRENCY,
  assess,
  atomicWrite,
  review,
  reviewBatches,
  reviewSchema,
  runWithConcurrency,
} from "../scripts/prompt-review";
import tools from "../catalog/tools.json";
import meta from "../catalog/meta.json";
import { catalog } from "../catalog";
import { services } from "../shared/services";
import { companionNames } from "../gateway/mcp/protocol";
import { promptInputs } from "../scripts/review-inputs";

const syntheticKeywords = vi.hoisted(() => ({}) as Record<string, string>);
vi.mock("../shared/tool-keywords", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../shared/tool-keywords")>();
  return {
    ...actual,
    keywords: new Proxy(actual.keywords, {
      get(target, prop, receiver) {
        if (typeof prop === "string" && prop in syntheticKeywords)
          return syntheticKeywords[prop];
        return Reflect.get(target, prop, receiver);
      },
      has(target, prop) {
        if (typeof prop === "string" && prop in syntheticKeywords) return true;
        return Reflect.has(target, prop);
      },
    }),
  };
});

type Snapshot = Parameters<typeof reviewBatches>[0];
const liveSnapshot = { tools, meta } as Snapshot;
const fileConsumer = catalog.find((e) => e.fileIO)!;
const plainServices = catalog.filter((e) => !e.fileIO && e.slug !== "files");
const primaryPlain = plainServices[0]!;
const secondaryPlain = plainServices[1]!;
const otherService = catalog.find(
  (e) =>
    e.slug !== "files" &&
    e.slug !== fileConsumer.slug &&
    e.slug !== primaryPlain.slug,
)!;
const companionIds = [...companionNames].map((name) => `files.${name}`).sort();
const sampleCompanionId = companionIds[0]!;
const freshnessProp = {
  type: "object",
  description: "新鲜度元数据",
  properties: {
    cached: { type: "boolean", description: "是否复用缓存" },
    age_sec: { type: "integer", minimum: 0, description: "缓存年龄秒数" },
    ttl_sec: { type: "integer", minimum: 0, description: "缓存有效秒数" },
    fetched_at: { type: "string", description: "采集时间" },
  },
  required: ["cached", "age_sec", "ttl_sec", "fetched_at"],
  additionalProperties: false,
};
const defaultAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};
const makeTool = (
  service: string,
  name: string,
  description = "查询测试数据。返回简洁结果。",
  annotations: Record<string, boolean> = defaultAnnotations,
): Snapshot["tools"][number] => ({
  id: `${service}.${name}`,
  service,
  name,
  title: "测试工具",
  description,
  annotations,
  inputSchema: {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    type: "object",
    properties: { key: { type: "string", description: "测试键" } },
    additionalProperties: false,
  },
  outputSchema: {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    type: "object",
    properties: {
      value: { type: "string", description: "结果值" },
      ...(service === "files" ? {} : { freshness: freshnessProp }),
    },
    required: service === "files" ? ["value"] : ["value", "freshness"],
    additionalProperties: false,
  },
});
const primaryTool = makeTool(primaryPlain.slug, "ping");
const extraFilesTools = Array.from({ length: 5 }, (_, i) =>
  makeTool("files", `extra_${i}`),
);
const accountServices = new Set<string>(
  services.filter((s) => "account" in s).map((s) => s.slug),
);
const syntheticTools = [
  ...Array.from(accountServices, (slug) => {
    const status = makeTool(
      slug,
      "get_status",
      "查询连接状态。未连接或凭证失效时，请把 connect_url 发给用户重新授权。",
    );
    Object.assign(status.outputSchema!.properties!, {
      connect_url: { type: "string", description: "账号连接地址" },
    });
    return status;
  }),
  ...companionIds.map((id) => {
    const live = tools.find((t) => t.id === id)!;
    return makeTool(
      "files",
      id.slice("files.".length),
      "查询测试数据。返回简洁结果。",
      live.annotations,
    );
  }),
  ...extraFilesTools,
  makeTool(fileConsumer.slug, "consume_file"),
  makeTool(fileConsumer.slug, "shared_action"),
  primaryTool,
  makeTool(secondaryPlain.slug, "shared_action"),
  ...catalog
    .filter(
      (e) =>
        e.slug !== "files" &&
        e.slug !== fileConsumer.slug &&
        e.slug !== primaryPlain.slug &&
        e.slug !== secondaryPlain.slug,
    )
    .map((e) => makeTool(e.slug, "item")),
];
for (const t of syntheticTools) {
  if (!companionIds.includes(t.id))
    syntheticKeywords[t.id] = `合成关键词 ${t.name}`;
}
const syntheticMeta = Object.fromEntries(
  catalog.map((e) => [
    e.slug,
    {
      instructions: accountServices.has(e.slug)
        ? "未绑定或授权过期时，向用户提供 connect_url 以便重连。"
        : "本服务用于测试。调用时保持参数准确。",
    },
  ]),
);
const snapshot = {
  tools: syntheticTools,
  meta: syntheticMeta,
} as Parameters<typeof reviewBatches>[0];
const ok = { verdict: "PASS", blocks: [], nits: [] };
const score = (id: string) => ({
  id,
  P: 5,
  U: 4,
  B: 3,
  A: 4,
  C: 4,
  K: 4,
  annotation_contradiction: false,
});
const issue = {
  location: "a",
  rule: "annotation_contradiction",
  reason: "冲突",
  suggestion: "修复",
};
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};
const batchLabel = (data: unknown) => {
  const scope = (data as { scope: unknown }).scope;
  return typeof scope === "string" ? scope : "hub";
};
const passFor = (data: unknown) => ({
  ...ok,
  scores: (data as { targets: string[] }).targets.map(score),
});
it("requires exact score coverage and independently enforces contradiction blocks", () => {
  const check = (...scores: unknown[]) => assess({ ...ok, scores }, ["a"]);
  const s = score("a"),
    bad = { ...s, annotation_contradiction: true };
  for (const list of [
    [],
    [s, s],
    [score("b")],
    [{ ...s, P: 0 }],
    [{ ...s, K: 6 }],
    [{ ...s, U: 3.5 }],
    [bad],
    [{ ...bad, B: 1 }],
  ])
    expect(() => check(...list)).toThrow();
  const blocked = { ...ok, blocks: [issue] };
  expect(() => assess({ ...blocked, scores: [bad] }, ["a"])).toThrow();
  expect(assess({ ...blocked, scores: [{ ...bad, B: 1 }] }, ["a"]).ok).toBe(
    false,
  );
  expect(check(s)).toMatchObject({
    ok: true,
    grades: [{ total: 4.05, grade: "A", nit: false }],
  });
  expect(check({ ...s, P: 1 })).toMatchObject({
    ok: false,
    grades: [{ blocked: true }],
  });
  expect(reviewSchema.parse(ok)).toEqual(ok);
  expect(reviewSchema.safeParse({ ...ok, scores: [s] }).success).toBe(false);
});

it("blocks low weighted scores and weak dimensions even on PASS", () => {
  const base = { ...score("a"), P: 3, U: 3, B: 3, A: 3, C: 3, K: 3 };
  const check = (patch: object) =>
    assess({ ...ok, scores: [{ ...base, ...patch }] }, ["a"]);
  expect(check({ C: 2 })).toMatchObject({
    ok: false,
    grades: [{ total: 2.9 }],
  });
  expect(check({ C: 2, K: 4 })).toMatchObject({
    ok: true,
    grades: [{ total: 3 }],
  });
  expect(check({ P: 5, U: 4, K: 1 })).toMatchObject({
    ok: false,
    grades: [{ total: 3.5 }],
  });
  for (const A of [undefined, null, "4", NaN, Infinity])
    expect(() => check({ A })).toThrow();
  expect(() => assess(ok, ["a"])).toThrow();
});

it.each([
  [10, [10]],
  [11, [6, 5]],
  [21, [7, 7, 7]],
] as const)("partitions %i tools", (n, sizes) => {
  const synthTools = Array.from({ length: n }, (_, i) =>
    makeTool(primaryPlain.slug, "sample_" + i),
  );
  const batches = reviewBatches({ ...snapshot, tools: synthTools }).filter(
    (b) => b.scope === primaryPlain.slug,
  );
  expect(batches.map((b) => b.targets.length)).toEqual(sizes);
});
it("splits large services with balanced coverage and concise sibling summaries", () => {
  const largeTools = Array.from({ length: 23 }, (_, i) =>
    makeTool(
      primaryPlain.slug,
      "op_" + i,
      `执行第 ${i} 项操作。包含额外补充细节。`,
    ),
  );
  const batches = reviewBatches({ ...snapshot, tools: largeTools }).filter(
    (b) => b.scope === primaryPlain.slug,
  );
  expect(batches.length).toBeGreaterThan(1);
  const sizes = batches.map((b) => b.targets.length);
  expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(1);
  expect(sizes.every((s) => s < largeTools.length)).toBe(true);
  const allTargets = batches.flatMap((b) => b.targets);
  expect(allTargets).toHaveLength(largeTools.length);
  expect(new Set(allTargets)).toEqual(new Set(largeTools.map((t) => t.id)));
  for (const batch of batches) {
    expect(batch.group.tools).toEqual(
      largeTools.filter((t) => batch.targets.includes(t.id)),
    );
    const others = largeTools.filter((t) => !batch.targets.includes(t.id));
    expect(batch.siblings.map((s) => s.id)).toEqual(others.map((t) => t.id));
    for (const orig of others) {
      const summary = batch.siblings.find((s) => s.id === orig.id)!;
      expect("name" in summary ? summary.name : undefined).toBe(orig.name);
      expect(summary.description?.length).toBeGreaterThan(0);
      expect(summary.description?.length).toBeLessThanOrEqual(
        orig.description!.length,
      );
      expect("inputSchema" in summary).toBe(false);
      expect("outputSchema" in summary).toBe(false);
    }
  }
});
it("smokes the live catalog batches for full non-overlapping target coverage", () => {
  const batches = reviewBatches(liveSnapshot);
  const hubBatch = batches.find((b) => typeof b.scope !== "string")!;
  expect(hubBatch).toBeTruthy();
  expect(hubBatch.siblings).toHaveLength(liveSnapshot.tools.length);
  expect(
    hubBatch.siblings.every(
      (t) =>
        "keywords" in t &&
        typeof t.keywords === "string" &&
        t.keywords.trim().length > 0,
    ),
  ).toBe(true);
  for (const entry of catalog) {
    const own = liveSnapshot.tools.filter((t) => t.service === entry.slug);
    const targets = batches
      .filter((b) => b.scope === entry.slug)
      .flatMap((b) => b.targets);
    expect(targets).toHaveLength(own.length);
    expect(new Set(targets)).toEqual(new Set(own.map((t) => t.id)));
  }
});
it("selects sibling consumers, metadata changes, removals and keyword-only changes", () => {
  const before = structuredClone(snapshot);
  before.tools.find((t) => t.id === sampleCompanionId)!.description = "旧文";
  const groups = reviewBatches(snapshot, before);
  const consumer = groups.find((g) => g.scope === fileConsumer.slug)!;
  expect(
    consumer.siblings
      .filter((t) => t.id.startsWith("files."))
      .map((t) => t.id)
      .sort(),
  ).toEqual(companionIds);
  expect(consumer.diff?.changed).toEqual([sampleCompanionId]);
  expect(
    groups[0]!.siblings
      .filter((t) => t.id.endsWith(".shared_action"))
      .map((t) => t.id)
      .sort(),
  ).toEqual(
    [
      `${fileConsumer.slug}.shared_action`,
      `${secondaryPlain.slug}.shared_action`,
    ].sort(),
  );
  expect(
    groups[0]!.siblings.every(
      (t) =>
        "keywords" in t &&
        typeof t.keywords === "string" &&
        t.keywords.trim().length > 0,
    ),
  ).toBe(true);
  expect(reviewBatches(snapshot, snapshot)).toHaveLength(1);
  expect(
    reviewBatches(snapshot, snapshot, ["shared/tool-keywords.ts"]),
  ).toHaveLength(reviewBatches(snapshot).length);
  const changed = structuredClone(snapshot);
  changed.meta[primaryPlain.slug]!.instructions = "测试说明。保持准确。";
  expect(reviewBatches(changed, snapshot).at(-1)!.scope).toBe(
    primaryPlain.slug,
  );
  const plainChanged = structuredClone(snapshot);
  plainChanged.tools.find((t) => t.id === primaryTool.id)!.description = "新文";
  const scoped = reviewBatches(plainChanged, before);
  expect(scoped[0]!.diff?.changed).toEqual(
    expect.arrayContaining([sampleCompanionId, primaryTool.id]),
  );
  expect(
    scoped.find((g) => g.scope === primaryPlain.slug)!.diff?.changed,
  ).toEqual([primaryTool.id]);
  expect(
    scoped.find((g) => g.scope === fileConsumer.slug)!.diff?.changed,
  ).toEqual([sampleCompanionId]);
  changed.tools.pop();
  expect(reviewBatches(snapshot, changed)[0]!.diff?.changed).toContain(
    snapshot.tools.at(-1)!.id,
  );
});

function mockIO(
  changed = "gateway/codemode/prompts.ts",
  fixture?: { meta: unknown; tools: unknown },
) {
  let ticketData: string | undefined;
  const read = vi.fn((path: string) => {
    if (path === "ticket") return ticketData ?? "";
    if (fixture && path === "catalog/meta.json")
      return JSON.stringify(fixture.meta);
    if (fixture && path === "catalog/tools.json")
      return JSON.stringify(fixture.tools);
    return readFileSync(path, "utf8");
  });
  const git = vi.fn((cmd: string, arg: string) =>
    cmd === "show"
      ? read(arg.split(":")[1]!)
      : cmd === "diff"
        ? changed
        : "ticket",
  );
  const ask = vi.fn(
    async (
      _config: unknown,
      _system: string,
      data: unknown,
    ): Promise<unknown> => passFor(data),
  );
  const exists = vi.fn((path: PathLike) =>
    path === "ticket" ? ticketData !== undefined : false,
  );
  const write = vi.fn((path: string, data: string) => {
    if (path === "ticket") ticketData = data;
  });
  return {
    read,
    git,
    ask,
    exists,
    write,
    log: vi.fn(),
    getTicket: () =>
      ticketData === undefined ? undefined : JSON.parse(ticketData),
    setTicket: (raw: string | undefined) => {
      ticketData = raw;
    },
  };
}
it("all checks disk before reviewing every target without git or ticket IO", async () => {
  const io = mockIO();
  await review("all", io);
  expect(io.ask).toHaveBeenCalledTimes(reviewBatches(liveSnapshot).length);
  const ids = io.log.mock.calls.flatMap(([r]) =>
    r.grades.map((g: { id: string }) => g.id),
  );
  expect(ids.sort()).toEqual(
    ["hub.search_tools", "hub.run_code", ...tools.map((t) => t.id)].sort(),
  );
  expect(io.git).not.toHaveBeenCalled();
  expect(io.exists).not.toHaveBeenCalled();
  expect(io.write).not.toHaveBeenCalled();
  expect(io.read.mock.calls.every(([p]) => p.startsWith("catalog/"))).toBe(
    true,
  );
  io.read.mockReturnValueOnce("{}");
  await expect(review("all", io)).rejects.toThrow("目录");
  expect(io.ask).toHaveBeenCalledTimes(reviewBatches(liveSnapshot).length);
});

it("caps concurrency at CONCURRENCY and logs all-mode results in batch order", async () => {
  let active = 0;
  let peak = 0;
  const visited: number[] = [];
  const gates = Array.from({ length: 14 }, () => deferred<void>());
  const work = runWithConcurrency(gates.length, CONCURRENCY, async (index) => {
    active += 1;
    peak = Math.max(peak, active);
    visited.push(index);
    await gates[index]!.promise;
    active -= 1;
    if (index === 3) throw new Error("slot-3");
  });
  await Promise.resolve();
  expect(active).toBe(CONCURRENCY);
  expect(peak).toBe(CONCURRENCY);
  for (let i = 0; i < gates.length; i++) gates[i]!.resolve();
  await expect(work).rejects.toThrow("slot-3");
  expect(peak).toBe(CONCURRENCY);
  expect(visited.sort((a, b) => a - b)).toEqual(
    Array.from({ length: 14 }, (_, i) => i),
  );

  const expected = reviewBatches(liveSnapshot);
  const io = mockIO();
  const batchGates = expected.map(() => deferred<unknown>());
  let inFlight = 0;
  let maxInFlight = 0;
  io.ask.mockImplementation(async (_config, _system, data) => {
    const idx = expected.findIndex(
      (b) => b.targets[0] === (data as { targets: string[] }).targets[0],
    );
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    const result = await batchGates[idx]!.promise;
    inFlight -= 1;
    return result;
  });
  const pending = review("all", io);
  await vi.waitFor(() =>
    expect(inFlight).toBe(Math.min(CONCURRENCY, expected.length)),
  );
  expect(maxInFlight).toBe(Math.min(CONCURRENCY, expected.length));
  for (let i = expected.length - 1; i >= 0; i--) {
    batchGates[i]!.resolve(passFor(expected[i]));
    await Promise.resolve();
  }
  await pending;
  expect(
    io.log.mock.calls.map(([r]) => r.grades.map((g: { id: string }) => g.id)),
  ).toEqual(expected.map((b) => b.targets));
});

it("staged revalidates cached verdict, scores and global context across all batches", async () => {
  const io = mockIO("shared/tool-keywords.ts", snapshot);
  const total = reviewBatches(snapshot).length;
  await review("staged", io);
  expect(io.ask).toHaveBeenCalledTimes(total);
  const ticket = io.getTicket();
  expect(ticket.version).toBe("TDQS-2");
  expect(Object.keys(ticket.batches)).toHaveLength(total);

  io.ask.mockClear();
  await review("staged", io);
  expect(io.ask).not.toHaveBeenCalled();

  const keys = Object.keys(ticket.batches);
  const targetKey = keys[0]!;
  ticket.batches[targetKey].verdict = "FAIL";
  io.setTicket(JSON.stringify(ticket));
  await review("staged", io);
  expect(io.ask).toHaveBeenCalledTimes(1);

  ticket.batches[targetKey].verdict = "PASS";
  const dropped = ticket.batches[targetKey].scores.pop();
  io.setTicket(JSON.stringify(ticket));
  await review("staged", io);
  expect(io.ask).toHaveBeenCalledTimes(2);
  ticket.batches[targetKey].scores.push(dropped);
  dropped.K = 1;
  io.setTicket(JSON.stringify(ticket));
  await review("staged", io);
  expect(io.ask).toHaveBeenCalledTimes(3);
  dropped.K = 4;

  io.setTicket(JSON.stringify({ ...ticket, version: "TDQS-0" }));
  io.ask.mockClear();
  await review("staged", io);
  expect(io.ask).toHaveBeenCalledTimes(total);

  let extraFile = "";
  let extraContent = "";
  io.read.mockImplementation((p) => {
    if (p === "ticket") return JSON.stringify(ticket);
    if (p === "catalog/meta.json") return JSON.stringify(snapshot.meta);
    if (p === "catalog/tools.json") return JSON.stringify(snapshot.tools);
    return readFileSync(p, "utf8") + (p === extraFile ? extraContent : "");
  });
  for (const file of [
    "scripts/prompt-review.ts",
    "shared/tool-keywords.ts",
    "shared/tool-contract.ts",
    "scripts/prompt-lint.ts",
  ]) {
    extraFile = file;
    extraContent = " ";
    io.ask.mockClear();
    await review("staged", io);
    expect(io.ask, file).toHaveBeenCalledTimes(total);
  }
  extraFile = "";

  const baseHeadMeta = JSON.stringify({
    ...syntheticMeta,
    [primaryPlain.slug]: { instructions: "基线变化。保持准确。" },
  });
  io.git.mockImplementation((cmd: string, arg: string) => {
    if (cmd === "show" && arg === "HEAD:catalog/meta.json") return baseHeadMeta;
    if (cmd === "show") return io.read(arg.split(":")[1]!);
    if (cmd === "diff") return "shared/tool-keywords.ts";
    return "ticket";
  });
  io.ask.mockClear();
  await review("staged", io);
  expect(io.ask).toHaveBeenCalledTimes(total);
  io.git.mockImplementation((cmd: string, arg: string) =>
    cmd === "show"
      ? io.read(arg.split(":")[1]!)
      : cmd === "diff"
        ? "shared/tool-keywords.ts"
        : "ticket",
  );

  try {
    vi.stubEnv("PROMPT_REVIEW_MODEL", "other/model");
    io.ask.mockClear();
    await review("staged", io);
    expect(io.ask).toHaveBeenCalledTimes(total);

    vi.stubEnv("PROMPT_REVIEW_MODEL", "kimi/k3.2-flash");
    vi.stubEnv("MAGPIE_BASE_URL", "http://localhost:3425");
    io.ask.mockClear();
    await review("staged", io);
    expect(io.ask).toHaveBeenCalledTimes(total);
  } finally {
    vi.unstubAllEnvs();
  }
  expect(promptInputs).toContain("shared/tool-keywords.ts");
  expect(promptInputs).toContain("scripts/prompt-review.ts");
});

it("persists passing batches on partial failure or block and retries only unfinished batches", async () => {
  const total = reviewBatches(snapshot).length;
  const io = mockIO("shared/tool-keywords.ts", snapshot);
  let failOnce = true;
  io.ask.mockImplementation(async (_config, _system, data) => {
    if (batchLabel(data) === primaryPlain.slug && failOnce) {
      failOnce = false;
      throw new Error("timeout");
    }
    return passFor(data);
  });
  await expect(review("staged", io)).rejects.toThrow("timeout");
  expect(io.ask).toHaveBeenCalledTimes(total);
  expect(Object.keys(io.getTicket().batches)).toHaveLength(total - 1);

  io.ask.mockClear();
  io.log.mockClear();
  await review("staged", io);
  expect(io.ask).toHaveBeenCalledTimes(1);
  expect(batchLabel(io.ask.mock.calls[0]![2])).toBe(primaryPlain.slug);
  expect(Object.keys(io.getTicket().batches)).toHaveLength(total);
  expect(io.log).toHaveBeenCalledTimes(total);

  const ioBlock = mockIO("shared/tool-keywords.ts", snapshot);
  let blockOnce = true;
  ioBlock.ask.mockImplementation(async (_config, _system, data) => {
    if (batchLabel(data) === secondaryPlain.slug && blockOnce) {
      blockOnce = false;
      const target = (data as { targets: string[] }).targets[0]!;
      return {
        verdict: "FAIL",
        blocks: [
          {
            location: target,
            rule: "rule",
            reason: "bad",
            suggestion: "fix",
          },
        ],
        nits: [],
        scores: [score(target)],
      };
    }
    return passFor(data);
  });
  await expect(review("staged", ioBlock)).rejects.toThrow("提示词审稿未通过");
  expect(Object.keys(ioBlock.getTicket().batches)).toHaveLength(total - 1);

  ioBlock.ask.mockClear();
  await review("staged", ioBlock);
  expect(ioBlock.ask).toHaveBeenCalledTimes(1);
  expect(batchLabel(ioBlock.ask.mock.calls[0]![2])).toBe(secondaryPlain.slug);
  expect(Object.keys(ioBlock.getTicket().batches)).toHaveLength(total);
});

it("invalidates only affected batches when batch content changes", async () => {
  const io = mockIO("shared/tool-keywords.ts");
  let currentMeta = structuredClone(syntheticMeta);
  let currentTools = structuredClone(syntheticTools);
  io.read.mockImplementation((p) => {
    if (p === "ticket")
      return io.getTicket() ? JSON.stringify(io.getTicket()) : "";
    if (p === "catalog/meta.json") return JSON.stringify(currentMeta);
    if (p === "catalog/tools.json") return JSON.stringify(currentTools);
    return readFileSync(p, "utf8");
  });
  io.git.mockImplementation((cmd: string, arg: string) => {
    if (cmd === "show" && arg === "HEAD:catalog/meta.json")
      return JSON.stringify(syntheticMeta);
    if (cmd === "show" && arg === "HEAD:catalog/tools.json")
      return JSON.stringify(syntheticTools);
    if (cmd === "show") return io.read(arg.split(":")[1]!);
    if (cmd === "diff") return "shared/tool-keywords.ts";
    return "ticket";
  });
  await review("staged", io);

  const first = currentTools.find((t) => t.service === otherService.slug)!;
  Object.assign(first.outputSchema!, { description: "当前查询结果。" });
  io.ask.mockClear();
  await review("staged", io);
  expect(
    io.ask.mock.calls.map(([, , data]) => batchLabel(data)).sort(),
  ).toEqual(["hub", otherService.slug].sort());
  io.ask.mockClear();
  await review("staged", io);
  expect(io.ask).not.toHaveBeenCalled();

  currentMeta = structuredClone(syntheticMeta);
  currentMeta[primaryPlain.slug] = {
    instructions:
      currentMeta[primaryPlain.slug]!.instructions + "仅作连通确认。",
  };
  io.ask.mockClear();
  await review("staged", io);
  expect(io.ask.mock.calls.map(([, , data]) => batchLabel(data))).toEqual([
    primaryPlain.slug,
  ]);

  currentMeta = structuredClone(syntheticMeta);
  currentTools.find((t) => t.id === primaryTool.id)!.description +=
    "用于连通确认。";
  io.ask.mockClear();
  await review("staged", io);
  expect(
    io.ask.mock.calls.map(([, , data]) => batchLabel(data)).sort(),
  ).toEqual(["hub", primaryPlain.slug].sort());

  const filesBatches = reviewBatches(snapshot).filter(
    (b) => b.scope === "files",
  );
  expect(filesBatches.length).toBeGreaterThan(1);
  currentTools.find((t) => t.id === sampleCompanionId)!.description +=
    "用于临时分享。";
  io.ask.mockClear();
  await review("staged", io);
  // Appending a second sentence leaves the sibling batch’s first-sentence summary unchanged, so only the owning batch re-runs.
  const rerunFiles = io.ask.mock.calls.filter(
    ([, , data]) => batchLabel(data) === "files",
  );
  expect(rerunFiles).toHaveLength(1);
  expect((rerunFiles[0]![2] as { targets: string[] }).targets).toContain(
    sampleCompanionId,
  );
  const expectedFileConsumers = [
    "hub",
    "files",
    ...catalog
      .filter((entry) => entry.fileIO)
      .flatMap((entry) =>
        reviewBatches(snapshot)
          .filter((b) => b.scope === entry.slug)
          .map(() => entry.slug),
      ),
  ].sort();
  expect(
    io.ask.mock.calls.map(([, , data]) => batchLabel(data)).sort(),
  ).toEqual(expectedFileConsumers);
});

it("recovers from legacy or corrupted ticket files and prunes stale entries", async () => {
  const total = reviewBatches(snapshot).length;
  for (const raw of [
    "{broken",
    "",
    "null",
    "[]",
    "{}",
    JSON.stringify({
      sha256: "a".repeat(64),
      context: "b".repeat(64),
      reviews: [],
    }),
  ]) {
    const io = mockIO("shared/tool-keywords.ts", snapshot);
    io.setTicket(raw);
    await review("staged", io);
    expect(io.ask, raw).toHaveBeenCalledTimes(total);
    const saved = io.getTicket();
    expect(saved.version).toBe("TDQS-2");
    expect(Object.keys(saved.batches)).toHaveLength(total);
  }

  const io = mockIO("shared/tool-keywords.ts", snapshot);
  await review("staged", io);
  const saved = io.getTicket();
  const sampleReview = Object.values(saved.batches)[0];
  saved.batches["f".repeat(64)] = sampleReview;
  io.setTicket(JSON.stringify(saved));
  io.ask.mockClear();
  await review("staged", io);
  expect(io.ask).not.toHaveBeenCalled();
  expect(Object.keys(io.getTicket().batches)).toHaveLength(total);
});

it("writes tickets atomically without leaving temp files", () => {
  const dir = mkdtempSync(join(tmpdir(), "prompt-review-atomic-"));
  const target = join(dir, "prompt-review-pass.json");
  try {
    atomicWrite(target, '{"ok":true}\n');
    expect(readFileSync(target, "utf8")).toBe('{"ok":true}\n');
    expect(readdirSync(dir)).toEqual(["prompt-review-pass.json"]);
    expect(() => atomicWrite(dir, "fail")).toThrow();
    expect(readdirSync(dir)).toEqual(["prompt-review-pass.json"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
