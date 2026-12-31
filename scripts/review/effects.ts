import type { ToolDef } from "../../shared/mcp";
import { isDeepStrictEqual } from "node:util";

type Hints = ToolDef["annotations"];
type Wire = { name: string; annotations: Hints };
const contradictions = {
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
  throw Error(
    "review/evidence-missing evidence_missing " + id + " 请复跑对应行为用例",
  );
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
  const kinds = new Set<keyof typeof contradictions>();
  return {
    async entity(owner: string, subject: (result: T) => string | undefined) {
      const value = subject(await run(wire.name));
      if (!owner || !value) missing(def.id);
      if (value !== owner) kinds.add("externalEntity");
    },
    async repeat(read: () => Promise<unknown>) {
      const before = structuredClone(await read());
      await run(wire.name);
      const first = structuredClone(await read());
      await run(wire.name);
      const second = await read();
      if (first === undefined || second === undefined) missing(def.id);
      if (!isDeepStrictEqual(before, first)) kinds.add("businessMutation");
      if (!isDeepStrictEqual(first, second)) kinds.add("repeatAddsEffect");
    },
    async replace(read: () => Promise<string>) {
      const before = await read();
      await run(wire.name);
      const after = await read();
      if (before && after && before !== after) {
        kinds.add("businessMutation");
        kinds.add("destructiveChange");
      }
    },
    evidence() {
      return { id: def.id, caseId, kinds, wireName: wire.name };
    },
  };
}
type Evidence = ReturnType<Awaited<ReturnType<typeof observe>>["evidence"]>;
export function checkEffect(
  def: Wire & { id: string },
  wire: Wire,
  observed: Evidence,
): Conflict[] {
  const { id } = def;
  if (
    id !== observed.id ||
    wire.name !== observed.wireName ||
    def.name !== wire.name ||
    !observed.kinds.size
  )
    missing(id);
  if (!isDeepStrictEqual(def.annotations, wire.annotations))
    throw Error("review/input-mismatch " + id + " wire");
  return Array.from(observed.kinds).flatMap((kind) => {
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
}
export function checkRoot(tools: readonly Wire[]) {
  const expected = ["search_tools", "run_code"].map((name, i) => ({
    name,
    annotations: {
      readOnlyHint: i === 0,
      destructiveHint: i === 1,
      idempotentHint: i === 0,
      openWorldHint: i === 1,
    },
  }));
  if (
    !isDeepStrictEqual(
      tools.map(({ name, annotations }) => ({ name, annotations })),
      expected,
    )
  )
    throw Error("review/input-mismatch search_tools/run_code annotations");
}
