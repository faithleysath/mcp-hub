import { z } from "zod";

type SchemaNode = {
  type?: string;
  enum?: unknown[];
  items?: SchemaNode;
  properties?: Record<string, SchemaNode>;
};

export function formatZodIssues(schema: z.ZodObject, error: z.ZodError) {
  const root = z.toJSONSchema(schema, { io: "input" }) as SchemaNode;
  const basic = error.issues.filter((i) => i.code !== "custom");
  if (!basic.length) {
    const branch = error.issues.find(
      (i) => i.code === "custom" && i.params?.branch,
    );
    if (branch) return branch.message.slice(0, 150);
  }
  return (basic.length ? basic : error.issues)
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
      let reason = "不符合参数约束";
      switch (issue.code) {
        case "unrecognized_keys":
          reason = "未知字段数: " + issue.keys.length;
          break;
        case "invalid_type":
          reason = "应为 " + (field.type ?? "有效值");
          break;
        case "invalid_value":
          reason =
            field.enum && field.enum.length <= 6
              ? "应为 " + field.enum.join("|")
              : "选项无效";
          break;
        case "too_small":
          reason = "低于最小值";
          break;
        case "too_big":
          reason = "超过最大值";
          break;
        case "invalid_format":
          reason = "格式无效";
          break;
      }
      return (path.join(".") || "(根参数)") + ": " + reason;
    })
    .join("; ")
    .slice(0, 150);
}
