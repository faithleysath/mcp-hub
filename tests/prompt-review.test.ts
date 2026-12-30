import { it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import {
  assess,
  review,
  reviewBatches,
  reviewSchema,
} from "../scripts/prompt-review";
import tools from "../catalog/tools.json";
import meta from "../catalog/meta.json";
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
    ok: true,
    grades: [{ nit: true }],
  });
  expect(reviewSchema.parse(ok)).toEqual(ok);
  expect(reviewSchema.safeParse({ ...ok, scores: [s] }).success).toBe(false);
});

it("selects sibling consumers, metadata changes, removals and keyword-only changes", () => {
  const before = structuredClone(snapshot);
  before.tools.find((t) => t.id === "files.create_link")!.description = "旧文";
  const groups = reviewBatches(snapshot, before);
  const music = groups.find((g) => g.scope === "netease-music")!;
  expect(music.siblings.map((t) => t.id).sort()).toEqual([
    "files.complete_upload",
    "files.create_link",
    "files.create_upload",
    "files.fetch_file",
    "files.get_file",
    "files.put_file",
  ]);
  expect(
    groups[0]!.siblings
      .filter((t) => t.id.endsWith(".list_messages"))
      .map((t) => t.id),
  ).toEqual(["tomato-novel.list_messages", "netease-music.list_messages"]);
  expect(groups[0]!.siblings.every((t) => t.keywords)).toBe(true);
  expect(reviewBatches(snapshot, snapshot)).toHaveLength(1);
  expect(
    reviewBatches(snapshot, snapshot, ["shared/tool-keywords.ts"]),
  ).toHaveLength(6);
  const changed = structuredClone(snapshot);
  changed.meta.ai!.instructions = "测试";
  expect(reviewBatches(changed, snapshot).at(-1)!.scope).toBe("ai");
  changed.tools.pop();
  expect(reviewBatches(snapshot, changed)[0]!.diff?.changed).toContain(
    "ai.echo",
  );
});

function mockIO() {
  const read = vi.fn((path: string) => readFileSync(path, "utf8"));
  const git = vi.fn((cmd: string, arg: string) =>
    cmd === "show"
      ? read(arg.split(":")[1]!)
      : cmd === "diff"
        ? "gateway/codemode/prompts.ts"
        : "ticket",
  );
  const ask = vi.fn(
    async (_config: unknown, _system: string, data: unknown) => ({
      ...ok,
      scores: (data as { targets: string[] }).targets.map(score),
    }),
  );
  return {
    read,
    git,
    ask,
    exists: vi.fn(() => false),
    write: vi.fn((_path: string, _data: string) => {}),
    log: vi.fn(),
  };
}
it("all checks disk before reviewing every target without git or ticket IO", async () => {
  const io = mockIO();
  await review("all", io);
  expect(io.ask).toHaveBeenCalledTimes(6);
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
  expect(io.ask).toHaveBeenCalledTimes(6);
});
it("staged revalidates cached verdict, scores and context", async () => {
  const io = mockIO();
  await review("staged", io);
  const ticket = JSON.parse(io.write.mock.calls[0]![1]);
  io.exists.mockReturnValue(true);
  let extra = "";
  io.read.mockImplementation((p) =>
    p === "ticket"
      ? JSON.stringify(ticket)
      : readFileSync(p, "utf8") +
        (p === "scripts/prompt-review.ts" ? extra : ""),
  );
  await review("staged", io);
  expect(io.ask).toHaveBeenCalledTimes(1);
  ticket.reviews[0].verdict = "FAIL";
  await review("staged", io);
  ticket.reviews[0].verdict = "PASS";
  const first = ticket.reviews[0].scores.pop();
  await review("staged", io);
  ticket.reviews[0].scores.push(first);
  extra = " ";
  await review("staged", io);
  expect(io.ask).toHaveBeenCalledTimes(4);
  expect(promptInputs).toContain("shared/tool-keywords.ts");
  expect(promptInputs).toContain("scripts/prompt-review.ts");
});
