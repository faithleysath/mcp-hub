import { z } from "zod";

// A mode can select one of several upstream collections. Publish just the selected list.
export function listContract(output: z.ZodObject, fields: string[]) {
  const shape: z.ZodRawShape = { ...output.shape };
  const variants = fields
    .map((key) => shape[key])
    .filter(Boolean) as z.ZodType[];
  if (!variants.length) throw Error("Missing collection: " + fields.join(","));
  const arrays = variants.map((v) =>
    v instanceof z.ZodOptional ? v.unwrap() : v,
  ) as z.ZodType[];
  // Reject a mismatched variant before Zod can strip its distinguishing fields.
  const items =
    arrays.length === 1
      ? arrays[0]
      : z.union(
          arrays.map((a) =>
            a instanceof z.ZodArray && a.element instanceof z.ZodObject
              ? z.array(a.element.strict())
              : a,
          ),
        );
  const count = z.int().nonnegative();
  const rest = Object.fromEntries(
    Object.entries(shape).filter(([k]) => !fields.includes(k) && k !== "count"),
  );
  const schema = z.object({
    ...rest,
    items,
    limit: count,
    returned: count,
    ...("next_offset" in shape ? { offset: count } : {}),
    ...("next_cursor" in shape ? { cursor: z.string().nullable() } : {}),
  });
  return {
    schema,
    project(value: Record<string, any>, args: Record<string, any>) {
      const key =
        fields.find((k) => Array.isArray(value[k]) && value[k].length) ??
        fields.find((k) => Array.isArray(value[k]));
      const items = key ? value[key] : [];
      const returned = items?.length ?? 0;
      return {
        ...value,
        items,
        returned,
        limit: args.limit ?? returned,
        ...("next_offset" in shape
          ? {
              offset: value.offset ?? args.offset ?? 0,
              next_offset: value.next_offset ?? null,
            }
          : {}),
        ...("next_cursor" in shape
          ? {
              cursor: args.cursor ?? null,
              next_cursor: value.next_cursor ?? null,
            }
          : {}),
      };
    },
  };
}
