import {
  callMetaSchema,
  makePlatformTools,
  platformTools,
  reservedPlatformName,
} from "./platform-tools";
export const codeMode = { calls: 32, parallel: 4, timeoutMs: 120000 };
import { failureCodes } from "./failure";
import { z } from "zod";
export const searchArgs = z.strictObject({
  query: z.string().optional(),
  service: z.string().optional(),
  tool: z.string().optional(),
  limit: z.int().min(1).max(50).optional(),
  cursor: z
    .string()
    .regex(/^(0|[1-9][0-9]{0,8})$/)
    .optional(),
  detail: z.boolean().optional(),
});
export const runArgs = z.strictObject({
  code: z.string().min(1),
});
function inputSchema(args: z.ZodObject) {
  return z.toJSONSchema(args, {
    target: "draft-2020-12",
    io: "input",
  });
}
const readOnly = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};
export const tools = [
  {
    name: "search_tools",
    annotations: readOnly,
    inputSchema: inputSchema(searchArgs),
    outputSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      additionalProperties: false,
      required: [
        "items",
        "total",
        "limit",
        "returned",
        "cursor",
        "next_cursor",
        "service_instructions",
      ],
      properties: {
        total: {
          description: "匹配条件的工具总数",
          type: "integer",
          minimum: 0,
        },
        limit: { description: "本次请求的条数上限", type: "integer" },
        returned: {
          description: "本页实际条数，受字节预算影响",
          type: "integer",
        },
        cursor: { description: "当前页的起始位置", type: ["string", "null"] },
        next_cursor: {
          description: "沿用检索条件续页，末页为空",
          type: ["string", "null"],
        },
        omitted_tools: {
          description:
            "剩余预算可列出的后续工具名，完整列表沿 next_cursor 续查",
          type: "array",
          items: { type: "string" },
        },
        notice: { description: "当前可见范围的补充说明", type: "string" },
        shared_types: {
          description: "本页签名与类型中引用的公共定义",
          type: "object",
          additionalProperties: { type: "string" },
        },
        service_instructions: {
          description: "按服务标识索引的调用约定",
          type: "object",
          additionalProperties: { type: "string" },
        },
        items: {
          description: "按匹配度排列的工具定义",
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            required: ["id", "title"],
            properties: {
              call: { description: "详情中的沙箱调用路径", type: "string" },
              signature: {
                description: "简略模式的沙箱调用路径和参数",
                type: "string",
              },
              title: { description: "面向用户的工具短名", type: "string" },
              id: { description: "服务与工具组成的限定名", type: "string" },
              service: {
                description: "工具所属服务的挂载标识",
                type: "string",
              },
              name: { description: "服务内的调用名", type: "string" },
              description: {
                description: "选择时机与行为边界",
                type: "string",
              },
              annotations: {
                description: "工具的读写与外部访问提示",
                type: "object",
                additionalProperties: false,
                properties: {
                  readOnlyHint: {
                    type: "boolean",
                    description: "是否只读业务数据",
                  },
                  destructiveHint: {
                    type: "boolean",
                    description: "是否可能造成破坏性变更",
                  },
                  idempotentHint: {
                    type: "boolean",
                    description: "重复执行是否无额外影响",
                  },
                  openWorldHint: {
                    type: "boolean",
                    description: "是否可能接触外部实体",
                  },
                },
              },
              inputSchema: {
                description: "详情模式的参数约束",
                type: "object",
              },
              input: {
                description: "超大工具的紧凑参数类型，省略范围见本页提示",
                type: "string",
              },
              output: {
                description: "结构化返回值的类型和字段含义",
                type: "string",
              },
            },
          },
        },
      },
    },
  },
  {
    name: "run_code",
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      openWorldHint: true,
      idempotentHint: false,
    },
    inputSchema: inputSchema(runArgs),
    outputSchema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      additionalProperties: false,
      required: ["value", "logs"],
      properties: {
        value: {},
        logs: {
          description: "按执行顺序收集的控制台输出",
          type: "array",
          items: { type: "string" },
        },
        truncated: {
          description:
            "输出超过 32 KiB 并已转存时为真，此时返回值为空且日志列表为空",
          type: "boolean",
        },
        overflow: {
          description: "超限时保存的完整返回值、日志与失败记录的文件信息及预览",
          type: "object",
          additionalProperties: false,
          required: [
            "file_id",
            "mime_type",
            "total_bytes",
            "expires_at",
            "preview",
            "preview_bytes",
            "hint",
          ],
          properties: {
            file_id: {
              description: "原文在临时储物柜中的文件编号",
              type: "string",
            },
            mime_type: {
              description: "转存文件的媒体类型",
              type: "string",
              enum: ["application/json", "text/plain"],
            },
            total_bytes: {
              description: "完整原文的 UTF-8 字节数",
              type: "integer",
              minimum: 1,
            },
            expires_at: {
              description: "文件失效的毫秒时间戳",
              type: "integer",
            },
            preview: {
              description: "按字符边界截取的原文开头",
              type: "string",
            },
            preview_bytes: {
              description: "预览的 UTF-8 字节数",
              type: "integer",
              minimum: 0,
            },
            hint: { description: "读取并筛选完整原文的方法", type: "string" },
          },
        },
        failed_calls: {
          description:
            "仅计子调用执行失败，含已捕获的错误。交付异常见回执中的子调用分类与转存编号",
          type: "array",
          minItems: 1,
          maxItems: codeMode.calls,
          items: {
            type: "object",
            additionalProperties: false,
            required: ["seq", "tool", "code"],
            properties: {
              seq: {
                description: "从一开始的子调用序号",
                type: "integer",
                minimum: 1,
                maximum: codeMode.calls,
              },
              tool: { description: "失败子调用的工具标识", type: "string" },
              code: {
                description: "失败分类，供判断后续处理",
                type: "string",
                enum: [...failureCodes],
              },
            },
          },
        },
      },
    },
  },
  ...platformTools,
];
export const hub = { slug: "hub", kind: "hub", tools } as const;
export const wireInputs = {
  hub,
  callMetaSchema,
  platformCompanions: makePlatformTools(false),
  reservedPlatformName,
};
