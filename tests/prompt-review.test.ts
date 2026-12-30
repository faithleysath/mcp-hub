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
import { promptInputs } from "../scripts/review-inputs";

const snapshot = { tools, meta } as Parameters<typeof reviewBatches>[0];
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
  const sample = snapshot.tools.find((t) => t.service === "ai")!;
  const tools = Array.from({ length: n }, (_, i) => ({
    ...sample,
    name: "sample_" + i,
    id: "ai.sample_" + i,
  }));
  const batches = reviewBatches({ ...snapshot, tools }).filter(
    (b) => b.scope === "ai",
  );
  expect(batches.map((b) => b.targets.length)).toEqual(sizes);
});
it("splits large services and preserves sibling purposes without full schemas", () => {
  for (const entry of catalog) {
    const batches = reviewBatches(snapshot).filter(
      (b) => b.scope === entry.slug,
    );
    const own = tools.filter((t) => t.service === entry.slug);
    expect(batches.length).toBe(
      own.length <= 10 ? 1 : Math.min(3, Math.ceil(own.length / 10)),
    );
    expect(batches.flatMap((b) => b.targets)).toEqual(own.map((t) => t.id));
    for (const batch of batches) {
      expect(batch.group.tools).toEqual(
        own.filter((t) => batch.targets.includes(t.id)),
      );
      for (const t of own.filter((t) => !batch.targets.includes(t.id))) {
        expect(batch.siblings.find((s) => s.id === t.id)).toEqual({
          id: t.id,
          name: t.name,
          description: t.description.split(/(?<=[。！？])/u, 1)[0],
        });
      }
    }
  }
});
it("selects sibling consumers, metadata changes, removals and keyword-only changes", () => {
  const before = structuredClone(snapshot);
  before.tools.find((t) => t.id === "files.create_link")!.description = "旧文";
  const groups = reviewBatches(snapshot, before);
  const music = groups.find((g) => g.scope === "netease-music")!;
  expect(
    music.siblings
      .filter((t) => t.id.startsWith("files."))
      .map((t) => t.id)
      .sort(),
  ).toEqual([
    "files.complete_upload",
    "files.create_link",
    "files.create_upload",
    "files.fetch_file",
    "files.get_file",
    "files.put_file",
  ]);
  expect(music.diff?.changed).toEqual(["files.create_link"]);
  expect(
    groups[0]!.siblings
      .filter((t) => t.id.endsWith(".list_messages"))
      .map((t) => t.id),
  ).toEqual(["tomato-novel.list_messages", "netease-music.list_messages"]);
  expect(groups[0]!.siblings.every((t) => "keywords" in t && t.keywords)).toBe(
    true,
  );
  expect(reviewBatches(snapshot, snapshot)).toHaveLength(1);
  expect(
    reviewBatches(snapshot, snapshot, ["shared/tool-keywords.ts"]),
  ).toHaveLength(reviewBatches(snapshot).length);
  const changed = structuredClone(snapshot);
  changed.meta.ai!.instructions = "测试";
  expect(reviewBatches(changed, snapshot).at(-1)!.scope).toBe("ai");
  const aiChanged = structuredClone(snapshot);
  aiChanged.tools.find((t) => t.id === "ai.echo")!.description = "新文";
  const scoped = reviewBatches(aiChanged, before);
  expect(scoped[0]!.diff?.changed).toEqual(
    expect.arrayContaining(["files.create_link", "ai.echo"]),
  );
  expect(scoped.find((g) => g.scope === "ai")!.diff?.changed).toEqual([
    "ai.echo",
  ]);
  expect(
    scoped.find((g) => g.scope === "netease-music")!.diff?.changed,
  ).toEqual(["files.create_link"]);
  changed.tools.pop();
  expect(reviewBatches(snapshot, changed)[0]!.diff?.changed).toContain(
    "ai.echo",
  );
});

function mockIO(changed = "gateway/codemode/prompts.ts") {
  let ticketData: string | undefined;
  const read = vi.fn((path: string) =>
    path === "ticket" ? (ticketData ?? "") : readFileSync(path, "utf8"),
  );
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
  expect(io.ask).toHaveBeenCalledTimes(reviewBatches(snapshot).length);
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
  expect(io.ask).toHaveBeenCalledTimes(reviewBatches(snapshot).length);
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

  const expected = reviewBatches(snapshot);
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
  const io = mockIO("shared/tool-keywords.ts");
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
  io.read.mockImplementation((p) =>
    p === "ticket"
      ? (JSON.stringify(ticket) as string)
      : readFileSync(p, "utf8") + (p === extraFile ? extraContent : ""),
  );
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
    ...meta,
    ai: { ...meta.ai, instructions: "基线变化。" },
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
  const io = mockIO("shared/tool-keywords.ts");
  let failOnce = true;
  io.ask.mockImplementation(async (_config, _system, data) => {
    if (batchLabel(data) === "ai" && failOnce) {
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
  expect(batchLabel(io.ask.mock.calls[0]![2])).toBe("ai");
  expect(Object.keys(io.getTicket().batches)).toHaveLength(total);
  expect(io.log).toHaveBeenCalledTimes(total);

  const ioBlock = mockIO("shared/tool-keywords.ts");
  let blockOnce = true;
  ioBlock.ask.mockImplementation(async (_config, _system, data) => {
    if (batchLabel(data) === "bilibili" && blockOnce) {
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
  expect(batchLabel(ioBlock.ask.mock.calls[0]![2])).toBe("bilibili");
  expect(Object.keys(ioBlock.getTicket().batches)).toHaveLength(total);
});

it("invalidates only affected batches when batch content changes", async () => {
  const io = mockIO("shared/tool-keywords.ts");
  let currentMeta = structuredClone(meta);
  let currentTools = structuredClone(tools);
  io.read.mockImplementation((p) => {
    if (p === "ticket")
      return io.getTicket() ? JSON.stringify(io.getTicket()) : "";
    if (p === "catalog/meta.json") return JSON.stringify(currentMeta);
    if (p === "catalog/tools.json") return JSON.stringify(currentTools);
    return readFileSync(p, "utf8");
  });
  io.git.mockImplementation((cmd: string, arg: string) => {
    if (cmd === "show" && arg.startsWith("HEAD:"))
      return readFileSync(arg.slice("HEAD:".length), "utf8");
    if (cmd === "show") return io.read(arg.split(":")[1]!);
    if (cmd === "diff") return "shared/tool-keywords.ts";
    return "ticket";
  });
  await review("staged", io);

  const first = currentTools.find((t) => t.service === "tomato-novel")!;
  Object.assign(first.outputSchema, { description: "当前查询结果。" });
  io.ask.mockClear();
  await review("staged", io);
  expect(
    io.ask.mock.calls.map(([, , data]) => batchLabel(data)).sort(),
  ).toEqual(["hub", "tomato-novel"]);
  io.ask.mockClear();
  await review("staged", io);
  expect(io.ask).not.toHaveBeenCalled();

  currentMeta = structuredClone(meta);
  currentMeta.ai = {
    ...currentMeta.ai,
    instructions: currentMeta.ai.instructions + "仅作连通确认。",
  };
  io.ask.mockClear();
  await review("staged", io);
  expect(io.ask.mock.calls.map(([, , data]) => batchLabel(data))).toEqual([
    "ai",
  ]);

  currentMeta = structuredClone(meta);
  currentTools.find((t) => t.id === "ai.echo")!.description += "用于连通确认。";
  io.ask.mockClear();
  await review("staged", io);
  expect(
    io.ask.mock.calls.map(([, , data]) => batchLabel(data)).sort(),
  ).toEqual(["ai", "hub"]);

  currentTools.find((t) => t.id === "files.create_link")!.description +=
    "用于临时分享。";
  io.ask.mockClear();
  await review("staged", io);
  // The appended sentence leaves the other files batch’s one-sentence summary unchanged.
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
    const io = mockIO("shared/tool-keywords.ts");
    io.setTicket(raw);
    await review("staged", io);
    expect(io.ask, raw).toHaveBeenCalledTimes(total);
    const saved = io.getTicket();
    expect(saved.version).toBe("TDQS-2");
    expect(Object.keys(saved.batches)).toHaveLength(total);
  }

  const io = mockIO("shared/tool-keywords.ts");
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
