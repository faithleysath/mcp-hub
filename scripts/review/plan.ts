import { isDeepStrictEqual } from "node:util";
import { project, system, decide } from "./copy";
import { agentsSystem, assessAgents } from "./agents";
import type { Job } from "./core";
import { request } from "./core";
import type { projectTree } from "./project";
import { checkRoot } from "./effects";

export type Snapshot = Awaited<ReturnType<typeof projectTree>>;
type Prompts = NonNullable<Snapshot["prompts"]>;
type Target = ReturnType<typeof project>;
export const budget = 112 * 1024;
export function batches(p: Prompts, max = budget) {
  checkRoot(p.root.tools);
  function summary(t: Target) {
    const schema = t.inputSchema;
    const inputs = Object.entries(schema?.properties ?? {}).map(
      ([name, s]) => ({
        name,
        choices: s.enum ?? s.const,
        description: s.description,
      }),
    );
    return {
      id: t.id,
      name: t.name,
      title: t.title,
      description: t.description,
      keywords: p.keywords[t.id],
      required: schema?.required,
      inputs,
    };
  }
  const jobs: Job[] = [];
  function group(
    scope: string,
    instructions: string | undefined,
    tools: Target[],
    neighbors: Target[],
    context?: unknown,
  ) {
    const data = (slice: Target[]) => ({
      scope,
      context,
      ownsInstructions: jobs.length === start,
      targets: slice.map((t) => t.id),
      group: { instructions, tools: slice },
      siblings: [...neighbors, ...tools.filter((t) => !slice.includes(t))].map(
        summary,
      ),
    });
    const start = jobs.length;
    for (let i = 0; i < tools.length;) {
      let best;
      for (let j = i + 1; j <= tools.length; j++) {
        const candidate = data(tools.slice(i, j));
        if (Buffer.byteLength(request(system, candidate)) <= max)
          best = candidate;
      }
      if (!best)
        throw Error("review/input-mismatch 超出审稿字节预算 " + tools[i]!.id);
      const task = best;
      jobs.push({
        kind: "copy",
        system,
        version: "TDQS-2.1",
        data: task,
        assess: (raw) => decide(raw, task),
      });
      i += task.targets.length;
    }
  }
  const all = p.groups.flatMap((g) =>
    g.tools.filter((t) => !t.companion).map((t) => project(t, t.id)),
  );
  group(
    "hub",
    p.root.instructions,
    p.root.tools.map((t) => project(t, t.id)),
    all,
    { access: p.root.scope, services: p.root.services },
  );
  for (const g of p.groups)
    group(
      g.slug,
      g.instructions,
      g.tools.filter((t) => !t.companion).map((t) => project(t, t.id)),
      g.tools.filter((t) => t.companion).map((t) => project(t, t.id)),
    );
  return jobs;
}
export function plan(
  current: Snapshot,
  previous?: Snapshot,
  changed: string[] = [],
) {
  const jobs: Job[] = [];
  if (current.prompts) {
    const prior =
      previous?.prompts &&
      !changed.some((p) =>
        ["scripts/review/copy.ts", "scripts/review/plan.ts"].includes(p),
      )
        ? batches(previous.prompts)
        : [];
    const known = new Set(prior.map((j) => request(j.system, j.data)));
    jobs.push(
      ...batches(current.prompts).filter(
        (j) => !known.has(request(j.system, j.data)),
      ),
    );
  }
  const task = current.agents;
  if (
    task &&
    (changed.includes("scripts/review/agents.ts") ||
      !isDeepStrictEqual(task, previous?.agents))
  )
    jobs.push({
      kind: "agents",
      system: agentsSystem,
      version: "agents-2",
      data: task,
      assess: (raw) => assessAgents(raw, task),
    });
  return jobs;
}
