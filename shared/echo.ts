import { z } from "zod";
import { freshnessSchema } from "./contracts";
import { defineGatewayTool, READ_ONLY } from "./mcp";
import type { ServiceSlug } from "./services";

export function echoTool(service: ServiceSlug) {
  return defineGatewayTool({
    name: "echo",
    title: "测试连通性",
    description:
      "用 message 发送测试文字。核对 echo 中的原文和 service 中的服务标识，确认请求到达了预期的服务，数据新鲜度见 freshness。",
    input: z.strictObject({
      message: z.string().describe("要原样返回的测试文字，例如“你好”。"),
    }),
    output: z.strictObject({
      echo: z.string().describe("请求中发送的原文。"),
      service: z.literal(service).describe("收到请求的服务标识。"),
      freshness: freshnessSchema,
    }),
    annotations: { ...READ_ONLY, openWorldHint: false },
  });
}
