export const kinds = ["bug", "feature", "question"];
export const feedbackTool = {
  name: "submit_feedback",
  title: "提交公开反馈",
  description:
    "经用户明确同意后提交故障、建议或问题，可能公开创建 GitHub Issue 或附议。请勿包含隐私、凭据、链接。正文合计 12–600 字。",
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  },
  inputSchema: {
    type: "object",
    additionalProperties: false,
    required: ["kind", "summary", "detail"],
    properties: {
      kind: { type: "string", enum: kinds, description: "故障、建议或咨询" },
      summary: {
        type: "string",
        minLength: 1,
        maxLength: 80,
        description: "一句话概括",
      },
      detail: {
        type: "string",
        minLength: 1,
        maxLength: 600,
        description: "实际情况和预期效果",
      },
      tool_name: { type: "string", description: "涉及的工具名" },
      repro: { type: "string", description: "复现步骤" },
    },
  },
};
export type Feedback = {
  kind: string;
  summary: string;
  detail: string;
  tool_name?: string;
  repro?: string;
};
