import { isDeepStrictEqual } from "node:util";
const fields = [
  "title",
  "description",
  "annotations",
  "inputSchema",
  "outputSchema",
] as const;
export type Tool = { id: string } & Partial<
  Record<(typeof fields)[number], unknown>
>;
export function contractDiff(before: Tool[], now: Tool[]) {
  const old = new Map(before.map((t) => [t.id, t]));
  const changes = [];
  for (const t of now) {
    const from = old.get(t.id);
    old.delete(t.id);
    const changed = fields.filter(
      (key) => !isDeepStrictEqual(from?.[key], t[key]),
    );
    if (!from || changed.length)
      changes.push({
        id: t.id,
        action: from ? "modified" : "added",
        fields: changed,
      });
  }
  for (const id of old.keys())
    changes.push({ id, action: "removed", fields: [] });
  return changes.map(({ id, action, fields }) => ({
    tool: /^[a-z][a-z0-9-]*\.[a-z][a-z0-9_]*$/.test(id) ? id : "redacted",
    action,
    fields,
  }));
}
