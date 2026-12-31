import { it, expect } from "vitest";
import { decide, project } from "../scripts/review/copy";
import { batches, plan, budget } from "../scripts/review/plan";
import { request } from "../scripts/review/core";
import { projectTree } from "../scripts/review/project";
import { requireEvidence, reviews } from "../scripts/review-inputs";
const ok = { findings: [] };
const score = (id: string) => ({
  id,
  P: 5,
  U: 4,
  B: 3,
  A: 4,
  C: 4,
  K: 4,
});
const issue = {
  id: "a",
  path: "description",
  quote: "说明",
  dimension: "C",
  kind: "suggestion",
  reason: "不清",
  fix: "补充",
};
const task = {
  targets: ["a"],
  group: { tools: [project({ name: "a", description: "说明" }, "a")] },
};

it("rejects missing scores, invented locations and model adjudication", () => {
  const s = score("a");
  for (const scores of [
    [],
    [s, s],
    [score("b")],
    [{ ...s, P: 0 }],
    [{ ...s, K: 6 }],
    [{ ...s, U: 3.5 }],
    [{ ...s, annotation_contradiction: true }],
    [{ ...s, U: 1 }],
  ])
    expect(() => decide({ ...ok, scores }, task)).toThrow();
  for (const patch of [
    { verdict: "PASS" },
    { findings: [{ ...issue, rule: "annotation_contradiction" }] },
    { findings: [{ ...issue, quote: "不存在" }] },
    { findings: [{ ...issue, kind: "contradiction" }] },
  ])
    expect(() => decide({ ...ok, scores: [s], ...patch }, task)).toThrow();
  expect(decide({ ...ok, scores: [s] }, task)).toMatchObject({
    ok: true,
    grades: [{ total: 4.05, grade: "A" }],
  });
});
it("enforces TDQS-2 independently of model preferences", () => {
  const check = (patch: object, dimension = "C") =>
    decide(
      {
        scores: [{ id: "a", P: 3, U: 3, B: 3, A: 3, C: 3, K: 3, ...patch }],
        findings: [{ ...issue, dimension }],
      },
      task,
    );
  expect(check({}).ok).toBe(true);
  expect(check({ C: 2 })).toMatchObject({
    ok: false,
    grades: [{ total: 2.9 }],
  });
  expect(check({ C: 2, K: 4 })).toMatchObject({
    ok: true,
    grades: [{ total: 3 }],
  });
  expect(check({ P: 5, U: 4, K: 1 }, "K")).toMatchObject({
    ok: false,
    grades: [{ total: 3.5 }],
  });
  expect(() => check({ K: 1 })).toThrow();
});

it("covers modern tools once, excludes implementation hints and keeps complete sibling context within budget", async () => {
  const tree = await projectTree(["copy"], true);
  const p = tree.prompts!;
  const jobs = batches(p);
  const owners = new Set<string>(),
    targets: string[] = [];
  for (const j of jobs) {
    const data = j.data as any;
    expect(Buffer.byteLength(request(j.system, data))).toBeLessThanOrEqual(
      budget,
    );
    if (data.ownsInstructions) {
      expect(owners.has(data.scope)).toBe(false);
      owners.add(data.scope);
    }
    targets.push(...data.targets);
    for (const t of [...data.siblings, ...data.group.tools]) {
      expect(t).not.toHaveProperty("annotations");
      expect(t).not.toHaveProperty("effect");
    }
  }
  expect(owners.size).toBe(p.groups.length + 1);
  expect(targets.sort()).toEqual(
    [...p.root.tools, ...p.contracts].map((t) => t.id).sort(),
  );
  expect(() => batches(p, 50)).toThrow(/预算/);
  expect(plan(tree, structuredClone(tree))).toEqual([]);
  expect(plan(tree, tree, ["scripts/review/copy.ts"])).toHaveLength(
    jobs.length,
  );
  const reversed = structuredClone(tree);
  reversed.prompts!.groups.reverse();
  expect(
    plan(tree, reversed).every((j) => (j.data as any).scope === "hub"),
  ).toBe(true);
  const group = p.groups.find((g) => g.tools.some((t) => t.companion))!;
  const file = group.tools.find((t) => t.companion)!;
  const before = structuredClone(tree);
  file.description = "第一句。仅第二句消歧。";
  const edited = plan(tree, before);
  expect(edited.length).toBeGreaterThan(0);
  expect(edited.every((j) => (j.data as any).scope === group.slug)).toBe(true);
  expect(
    (edited[0]!.data as any).siblings.find((t: any) => t.id === file.id),
  ).toMatchObject({ description: file.description, inputs: expect.any(Array) });
  group.tools = group.tools.filter((t) => !t.companion);
  expect(plan(tree, before).length).toBeGreaterThan(0);
});
it("requires fresh evidence on contract changes even when the copy is unchanged", async () => {
  const tree = await projectTree(["copy"], true);
  const prior = structuredClone(tree);
  const target = tree.prompts!.contracts[0]!;
  target.annotations.readOnlyHint = !target.annotations.readOnlyHint;
  expect(plan(tree, prior)).toEqual([]);
  expect(() => requireEvidence(prior, tree, new Set())).toThrow(
    /evidence-missing/,
  );
  requireEvidence(prior, tree, new Set([target.id]));
  expect(reviews(["servers/sample/handlers.ts"], [], []).prompts).toBe(true);
});
