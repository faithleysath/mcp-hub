import { toolPolicy, type ToolDef } from "./mcp";

const keys = [
  "readOnlyHint",
  "destructiveHint",
  "idempotentHint",
  "openWorldHint",
] as const;
export const dialect = "https://json-schema.org/draft/2020-12/schema";

export function contractErrors(
  tool: {
    name: string;
    title?: string;
    description?: string;
    inputSchema?: { type?: unknown };
    outputSchema?: { type?: unknown };
    annotations?: Record<string, unknown>;
  },
  effect?: ToolDef["effect"],
) {
  const errors: string[] = [];
  if (!tool.name?.trim() || [...tool.name].length > 64)
    errors.push("name — 使用 1 至 64 个字符");
  if (!tool.title?.trim()) errors.push("title — 补充标题");
  if (!tool.description?.trim()) errors.push("tool-empty");
  for (const key of ["inputSchema", "outputSchema"] as const)
    if (tool[key]?.type !== "object") errors.push(key + " — 需要对象结构");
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
