import type { tools, wireInputs } from "./tools";

export const HUB_INSTRUCTIONS =
  "聚合调用各服务。用 search_tools 查业务工具，写入或分支不清时按完整工具名查 detail=true。业务写入前向用户确认目标和影响，再用 run_code 执行。写入状态不明先用 inspect_calls 查回执，勿重发。本平台仅本人自用，已预授权自动记录私有安灯：遇工具故障、误导、异常慢、结果偏离、被迫绕路或明显缺能力，即使完成也无需询问，直接用 report_andon 记录一次并告知编号（仅手误不报，遵本轮只读或禁报及宿主审批）。";

const feedback =
  "平台反馈：本站仅本人自用，已预授权自动记录私有安灯。遇故障、误导、异常慢、结果偏离、绕路或缺能力，无需询问，直接用 report_andon 记录一次并告知编号。仅手误不报，遵本轮只读或禁报及宿主审批。";

export function directInstructions(
  kind: "inline" | "upstream",
  serviceText: string,
): string {
  if (!serviceText.trim()) return feedback;
  return kind === "inline"
    ? serviceText + "\n" + feedback
    : feedback + "\n上游服务说明\n" + serviceText;
}

const SEARCH_TOOLS_DESCRIPTION =
  "用中英文关键词查找工具，或按服务浏览目录。结果会附上本页涉及的服务说明。";

const RUN_CODE_DESCRIPTION =
  "用 hub.api(服务名) 查用法，await hub.<service>.<tool>(args) 调用，连字符可写成下划线。限 32 次、120 秒。按 err.code 捕获 ToolError，MetaError 终止。failed_calls 仅计执行失败，交付异常查回执 sub_calls 的 code 和 overflow_file_id。";

const SEARCH_PARAM_DESCRIPTIONS: Record<string, string> = {
  query:
    "用空格分隔关键词，结果须匹配所有词。搜索忽略大小写，连字符与下划线等价。",
  service: "只在该服务内搜索，不填关键词即可浏览全部工具。",
  tool: "已知工具名时，填写完整的“服务.工具”或工具短名。",
  limit: "每页显示的工具数。",
  cursor: "翻页时填写上一页返回的 next_cursor。",
  detail:
    "默认浏览输入和风险。开启后查看调用路径、工具说明、参数约束、返回类型和读写提示。",
};

const RUN_CODE_CODE_DESCRIPTION =
  "异步 JS 函数体。输出限 32 KiB，超限时可自动转存并返回 overflow。返回本次图片文件对象可附图，最多 8 张、共 2 MiB。";

const RUN_CODE_VALUE_DESCRIPTION =
  "脚本返回的结果。没有返回值或结果为 undefined 时为 null。";

export const companionNames = new Set([
  "put_file",
  "fetch_file",
  "create_upload",
  "complete_upload",
  "get_file",
  "create_link",
]);

type Inputs = typeof wireInputs;
type Discovery = {
  id: string;
  name: string;
  service: string;
  inputSchema: { required?: readonly string[] };
  outputSchema: { properties?: object };
};
type Access = { allowed: ReadonlySet<string>; map: Record<string, string[]> };
type ServiceInfo = { slug: string; name: string; summary: string };
export function overview(entries: readonly ServiceInfo[], access: Access) {
  return entries
    .filter((e) => access.map[e.slug])
    .map((e) => ({
      service: e.slug,
      name: e.name,
      summary: e.summary,
      count: access.map[e.slug]?.length ?? 0,
    }));
}

export function formatServices(
  entries: { service: string; count: number; summary: string }[],
) {
  if (!entries.length) return "无";
  const labels = entries.map((e) => e.service + "(" + e.count + ")");
  const fixed =
    SEARCH_TOOLS_DESCRIPTION + " 当前可用服务：。" + labels.join("；");
  const parts = entries.map((e) => [...e.summary.replace(/。+$/, "")]);
  const sizes = parts.map((p) => p.length);
  let excess =
    [...fixed].length +
    sizes.reduce((n, size) => n + (size ? size + 1 : 0), 0) -
    240;
  while (excess > 0) {
    const longest = Math.max(...sizes);
    if (!longest) break;
    sizes[sizes.indexOf(longest)] = longest - 1;
    excess -= longest === 1 ? 2 : 1;
  }
  return parts
    .map((part, i) => {
      const size = sizes[i]!;
      const role =
        size === part.length
          ? part.join("")
          : part.slice(0, size - 1).join("") + "…";
      return labels[i] + (size ? " " + role : "");
    })
    .join("；");
}

function describeParams(
  schema: (typeof tools)[number]["inputSchema" | "outputSchema"],
  descriptions: Record<string, string>,
) {
  return {
    ...schema,
    properties: Object.fromEntries(
      Object.entries(schema.properties ?? {}).map(([key, p]) => [
        key,
        {
          ...(typeof p === "object" ? p : {}),
          ...(descriptions[key] ? { description: descriptions[key] } : {}),
        },
      ]),
    ),
  };
}
function withReceipt<T extends { outputSchema: { properties?: object } }>(
  tool: T,
  callMetaSchema: Inputs["callMetaSchema"],
) {
  return {
    ...tool,
    outputSchema: {
      ...tool.outputSchema,
      properties: {
        ...tool.outputSchema.properties,
        call_meta: callMetaSchema,
      },
    },
  };
}
export function projectHub(
  { hub, callMetaSchema }: Inputs,
  index: readonly Discovery[],
  entries: readonly ServiceInfo[],
  access: Access,
) {
  const services = Object.keys(access.map);
  const summary = formatServices(overview(entries, access));
  const service = services.length ? { enum: services } : { not: {} };
  return {
    tools: hub.tools.map((base) => {
      const tool = withReceipt(base, callMetaSchema);
      if ("description" in tool) return tool;
      if (tool.name === "run_code") {
        const available = index.filter((t) => access.allowed.has(t.id));
        const simple = available.find(
          (t) =>
            !("required" in t.inputSchema && t.inputSchema.required?.length),
        );
        const example = simple ?? available[0];
        const args =
          example?.name === "echo"
            ? '{ message: "ping" }'
            : example?.id === "tomato-novel.search_books"
              ? '{mode:"hot"}'
              : simple
                ? "{}"
                : "args";
        const suffix = example
          ? ` 示例：return await hub.${normalize(example.service)}.${normalize(example.name)}(${args})。`
          : "";
        return {
          ...tool,
          title: "运行代码",
          description: RUN_CODE_DESCRIPTION + suffix,
          inputSchema: describeParams(tool.inputSchema, {
            code: RUN_CODE_CODE_DESCRIPTION,
          }),
          outputSchema: describeParams(tool.outputSchema, {
            value: RUN_CODE_VALUE_DESCRIPTION,
          }),
        };
      }
      const described = describeParams(
        tool.inputSchema,
        SEARCH_PARAM_DESCRIPTIONS,
      );
      return {
        ...tool,
        title: "查找工具",
        description: `${SEARCH_TOOLS_DESCRIPTION} 当前可用服务：${summary}。`,
        inputSchema: {
          ...described,
          properties: {
            ...described.properties,
            service: {
              type: "string",
              ...service,
              description: SEARCH_PARAM_DESCRIPTIONS.service,
            },
          },
        },
      };
    }),
  };
}
export const normalize = (s: string) => s.replaceAll("-", "_");

export function projectPlatform({
  hub,
  platformCompanions,
  callMetaSchema,
}: Inputs) {
  return platformCompanions.map((t) => ({
    def: withReceipt(
      { ...t, id: "hub." + t.name, service: hub.slug },
      callMetaSchema,
    ),
    owner: hub,
  }));
}
export function projectDirect<
  T extends Discovery,
  E extends { kind: "inline"; slug: string; fileIO?: boolean },
  U extends { slug: string; tools: readonly { name: string }[] },
>(
  inputs: Inputs,
  index: readonly T[],
  files: E,
  entry: NoInfer<E> | (U & { kind: "upstream" }),
  access: Access,
) {
  const { callMetaSchema, reservedPlatformName } = inputs;
  const companions = projectPlatform(inputs);
  if (entry.kind === "upstream") {
    const upstreamTools: readonly U["tools"][number][] = entry.tools;
    if (
      reservedPlatformName(entry.slug) ||
      entry.tools.some((t) => reservedPlatformName(t.name))
    )
      throw Error("平台工具名冲突");
    return [
      ...upstreamTools.map((def) => ({ def, owner: entry })),
      ...companions,
    ];
  }
  const own = index
    .filter((t) => t.service === entry.slug)
    .map((def) => ({ def, owner: entry }));
  if (entry.fileIO) {
    for (const def of index) {
      if (
        def.service === "files" &&
        companionNames.has(def.name) &&
        access.allowed.has(def.id)
      )
        own.push({ def, owner: files });
    }
  }
  return [
    ...own.map(({ def, owner }) => ({
      def: withReceipt(def, callMetaSchema),
      owner,
    })),
    ...companions,
  ];
}
export function wireTool<T extends { id: string; service: string }>({
  id: _id,
  service: _,
  ...tool
}: T) {
  return tool;
}
