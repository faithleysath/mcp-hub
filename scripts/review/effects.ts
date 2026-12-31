import type { ToolDef } from "../../shared/mcp";
import { isDeepStrictEqual } from "node:util";

import { appendFileSync } from "node:fs";
const measured = Symbol("measured");
type Hints = ToolDef["annotations"];
type Wire = { name: string; annotations: Hints };
export const contradictions = {
  externalEntity: ["openWorldHint", false],
  businessMutation: ["readOnlyHint", true],
  destructiveChange: ["destructiveHint", false],
  repeatAddsEffect: ["idempotentHint", true],
} as const;
export type Conflict = {
  id: string;
  rule: "annotation_contradiction";
  hint: keyof Hints;
  caseId: string;
};
function missing(id: string): never {
  throw Error("review/evidence-missing " + id + " 请复跑对应行为用例");
}

// Only measure user-visible state at a business boundary, never internal audit/cache traffic.
export async function observe<T>(
  def: Wire & { id: string },
  wire: Wire,
  caseId: string,
  run: (tool: string) => Promise<T>,
) {
  if (
    !isDeepStrictEqual(def.annotations, wire.annotations) ||
    def.name !== wire.name ||
    !def.id.endsWith("." + wire.name)
  )
    missing(def.id);
  let sampled = false;
  const covered = new Set<keyof Hints>();
  const kinds = new Set<keyof typeof contradictions>();
  return {
    async entity(owner: string, subject: (result: T) => string | undefined) {
      const value = subject(await run(wire.name));
      if (!owner || !value) missing(def.id);
      sampled = true;
      // A self-only sample never exercises the cross-account boundary.
      if (value !== owner) {
        covered.add("openWorldHint");
        kinds.add("externalEntity");
      }
    },
    async repeat(read: () => Promise<unknown>) {
      const before = structuredClone(await read());
      await run(wire.name);
      const first = structuredClone(await read());
      await run(wire.name);
      const second = await read();
      if (first === undefined || second === undefined) missing(def.id);
      sampled = true;
      covered.add("readOnlyHint");
      covered.add("idempotentHint");
      if (
        !isDeepStrictEqual(before, first) ||
        !isDeepStrictEqual(first, second)
      )
        kinds.add("businessMutation");
      if (!isDeepStrictEqual(first, second)) kinds.add("repeatAddsEffect");
    },
    async replace(read: () => Promise<string>) {
      const before = await read();
      await run(wire.name);
      const after = await read();
      if (!before || !after) missing(def.id);
      sampled = true;
      covered.add("readOnlyHint");
      covered.add("destructiveHint");
      if (before !== after) {
        kinds.add("businessMutation");
        kinds.add("destructiveChange");
      }
    },
    evidence() {
      return {
        covered: [...covered],
        [measured]: {
          id: def.id,
          caseId,
          kinds: new Set(kinds),
          sampled,
          wireName: wire.name,
          annotations: { ...wire.annotations },
        },
      };
    },
  };
}
type Evidence = ReturnType<Awaited<ReturnType<typeof observe>>["evidence"]>;
export function checkEffect(
  def: Wire & { id: string },
  wire: Wire,
  evidence: Evidence,
): Conflict[] {
  const observed = evidence[measured];
  const { id } = def;
  if (
    id !== observed.id ||
    wire.name !== observed.wireName ||
    def.name !== wire.name ||
    !observed.sampled
  )
    missing(id);
  if (!isDeepStrictEqual(def.annotations, wire.annotations))
    throw Error("review/input-mismatch " + id + " wire");
  const conflicts = Array.from(observed.kinds).flatMap<Conflict>((kind) => {
    const [hint, unsafe] = contradictions[kind];
    return wire.annotations[hint] === unsafe
      ? [
          {
            id,
            rule: "annotation_contradiction",
            hint,
            caseId: observed.caseId + "/" + kind,
          },
        ]
      : [];
  });
  const path = process.env.REVIEW_EVIDENCE;
  if (path && isDeepStrictEqual(observed.annotations, wire.annotations))
    appendFileSync(
      path,
      JSON.stringify({
        id,
        caseId: observed.caseId,
        covered: evidence.covered,
        conflicts,
      }) + "\n",
    );
  return conflicts;
}
export function checkRoot(
  tools: readonly { name: string; annotations?: unknown }[],
) {
  const expected = [
    "search_tools",
    "run_code",
    "inspect_calls",
    "report_andon",
  ].map((name) => {
    const read = name === "search_tools" || name === "inspect_calls";
    return {
      name,
      annotations: {
        readOnlyHint: read,
        destructiveHint: name === "run_code",
        idempotentHint: read,
        openWorldHint: name === "run_code",
      },
    };
  });
  if (
    !isDeepStrictEqual(
      tools.map(({ name, annotations }) => ({ name, annotations })),
      tools.length === 2 ? expected.slice(0, 2) : expected,
    )
  )
    throw Error("review/input-mismatch root tool order or annotations");
}
