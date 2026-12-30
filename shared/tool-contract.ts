import { toolPolicy, type ToolDef } from "./mcp";

const keys = [
  "readOnlyHint",
  "destructiveHint",
  "idempotentHint",
  "openWorldHint",
] as const;
export const dialect = "https://json-schema.org/draft/2020-12/schema";

function schemaErrors(
  node: unknown,
  path: string,
  business: boolean,
  errors: string[],
) {
  if (!node || typeof node !== "object") return;
  const schema = node as Record<string, unknown>;
  const input = path === "inputSchema";
  if (
    ("$schema" in schema || (business && (input || path === "outputSchema"))) &&
    schema.$schema !== dialect
  )
    errors.push(path + ": schema-dialect — 使用 2020-12");
  if (
    business &&
    (schema.type === "object" ||
      (Array.isArray(schema.type) && schema.type.includes("object")))
  ) {
    const extra = schema.additionalProperties;
    const dictionary =
      path.startsWith("inputSchema.") &&
      extra &&
      typeof extra === "object" &&
      "type" in extra &&
      !schema.properties;
    if (extra !== false && !dictionary)
      errors.push(path + ": open object — 请关闭额外属性");
  }
  for (const key of Object.keys(schema.properties ?? {})) {
    if (input && key === "count") errors.push("use limit instead of count");
    if (
      business &&
      (!/^[a-z][a-z0-9_]*$/.test(key) ||
        ["alias_of", "promoted", "include_aliases"].includes(key))
    )
      errors.push(path + ": invalid business field " + key);
  }
  for (const [key, value] of Object.entries(schema))
    schemaErrors(value, path + "." + key, business, errors);
}

export function contractErrors(
  tool: {
    name: string;
    title?: string;
    description?: string;
    inputSchema?: { type?: unknown };
    outputSchema?: { type?: unknown; properties?: unknown };
    annotations?: Record<string, unknown>;
  },
  effect?: ToolDef["effect"],
  business = true,
) {
  const errors: string[] = [];
  if (!tool.name?.trim() || [...tool.name].length > 64)
    errors.push("name — 使用 1 至 64 个字符");
  if (!tool.title?.trim()) errors.push("title — 补充标题");
  if (!tool.description?.trim()) errors.push("tool-empty");
  for (const key of ["inputSchema", "outputSchema"] as const) {
    if (tool[key]?.type !== "object") errors.push(key + " — 需要对象结构");
    schemaErrors(tool[key], key, business, errors);
  }
  const a = tool.annotations ?? {};
  for (const key of keys)
    if (typeof a[key] !== "boolean")
      errors.push("annotations." + key + " — 请填写布尔值");
  if (Object.keys(a).length !== keys.length)
    errors.push("annotations — 仅保留四项提示");
  if (a.readOnlyHint === true) {
    if (a.destructiveHint === true)
      errors.push(
        "annotations.destructiveHint: annotation_contradiction — 只读须为 false，写入改用 writeTool",
      );
    if (a.idempotentHint === false)
      errors.push("annotations.idempotentHint — 遵循 readTool 约定设为 true");
    if (
      /^(put|create|complete|extend|delete|revoke|post|update|manage|fetch)_/.test(
        tool.name,
      )
    )
      errors.push(
        "annotations.readOnlyHint: annotation_contradiction — 写入改用 writeTool",
      );
  }
  const write = effect?.write;
  const expected = effect
    ? [
        !write,
        write?.destructive ?? false,
        write?.idempotent ?? true,
        effect.openWorld,
      ]
    : tool.name === "run_code"
      ? [false, true, false, true]
      : undefined;
  if (expected)
    keys.forEach((key, i) => {
      if (a[key] !== expected[i])
        errors.push("annotations." + key + " — 与工具效果不符");
    });
  if (write) {
    const policy = toolPolicy({ readOnlyHint: a.readOnlyHint === true });
    if (!policy.bypassCache || policy.allowReplay)
      errors.push("write-policy — 写入须绕过缓存并禁用重放");
  }
  return errors;
}
