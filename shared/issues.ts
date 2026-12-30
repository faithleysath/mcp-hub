import { z } from "zod";

type SchemaNode = {
  type?: string;
  enum?: unknown[];
  items?: SchemaNode;
  properties?: Record<string, SchemaNode>;
};

export function formatZodIssues(schema: z.ZodObject, error: z.ZodError) {
  const root = z.toJSONSchema(schema, { io: "input" }) as SchemaNode;
  return error.issues
    .slice(0, 4)
    .map((issue) => {
      let field: SchemaNode = root;
      const path: string[] = [];
      for (const key of issue.path) {
        if (
          typeof key === "string" &&
          field.properties &&
          Object.hasOwn(field.properties, key)
        ) {
          field = field.properties[key]!;
          path.push(key);
        } else if (
          typeof key === "number" &&
          Number.isSafeInteger(key) &&
          key >= 0 &&
          key < 10000 &&
          field.items
        ) {
          field = field.items!;
          path.push(String(key));
        } else {
          path.length = 0;
          field = root;
          break;
        }
      }
      let reason = "constraint failed";
      switch (issue.code) {
        case "unrecognized_keys":
          reason = "unknown fields: " + issue.keys.length;
          break;
        case "invalid_type":
          reason = "expected " + (field.type ?? "valid value");
          break;
        case "invalid_value":
          reason =
            field.enum && field.enum.length <= 6
              ? "expected " + field.enum.join("|")
              : "invalid choice";
          break;
        case "too_small":
          reason = "below minimum";
          break;
        case "too_big":
          reason = "above maximum";
          break;
        case "invalid_format":
          reason = "invalid format";
          break;
      }
      return (path.join(".") || "(root)") + ": " + reason;
    })
    .join("; ")
    .slice(0, 150);
}
