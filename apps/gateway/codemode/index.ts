import index from "../../../build/discovery.json";
import { catalog, type Entry } from "../../../catalog";
import { feedbackTool } from "../../../shared/feedback";
import { codeMode, protection, tiers } from "../../../shared/policies";
import type { Env } from "../index";
import { scope, type Scope } from "../platform/scope";
const all = scope();
const string = { type: "string" };
const schema = feedbackTool.inputSchema;
const tools = [
  {
    name: "search_tools",
    description: "发现工具及 TypeScript 签名；detail=true 附完整参数定义。",
    inputSchema: {
      type: "object",
      properties: {
        query: string,
        service: string,
        tool: string,
        detail: { type: "boolean" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "run_code",
    description:
      "传入异步 JS 函数体，例如 return await hub.tomato_novel.get_hot_search({})。也可 await hub.call(service,tool,args)。返回 MCP result，图片以 index 对应外层附件。支持 print/console.log，无网络、定时器和反馈。最多 6 次调用、并发 2，代码 8 KiB、单工具 64 KiB、输出 16 KiB、25 秒。",
    inputSchema: {
      type: "object",
      properties: { code: string },
      required: ["code"],
      additionalProperties: false,
    },
  },
  {
    ...feedbackTool,
    inputSchema: {
      ...schema,
      required: ["service", ...schema.required],
      properties: {
        ...schema.properties,
        service: { type: "string", enum: catalog.map((e) => e.slug) },
      },
    },
  },
];
export const hub = { slug: "hub", kind: "hub", tools } as const;
export function handshake(
  method: string,
  version: string,
  access: Scope = all,
) {
  switch (method) {
    case "initialize":
      return {
        protocolVersion: [
          "2024-11-05",
          "2025-03-26",
          "2025-06-18",
          "2025-11-25",
        ].includes(version)
          ? version
          : "2025-11-25",
        capabilities: { tools: {} },
        serverInfo: { name: "mcp-hub", version: "3" },
      };
    case "tools/list":
      return {
        tools: tools.map((tool) =>
          tool.name === feedbackTool.name
            ? {
                ...tool,
                inputSchema: {
                  ...tool.inputSchema,
                  properties: {
                    ...tool.inputSchema.properties,
                    service: access.allowed.size
                      ? { type: "string", enum: Object.keys(access.map) }
                      : { not: {} },
                  },
                },
              }
            : tool,
        ),
      };
    case "ping":
      return {};
    case "resources/list":
      return { resources: [] };
    case "prompts/list":
      return { prompts: [] };
  }
}
const normalize = (s: string) => s.replaceAll("-", "_");
function resolve<T>(items: T[], name: string, key: (item: T) => string) {
  const matches = items.filter((x) => normalize(key(x)) === normalize(name));
  if (matches.length !== 1)
    throw Error(matches.length ? "Ambiguous name" : "Unknown service or tool");
  return matches[0];
}
function signature(p: any): string {
  if (p.enum) return p.enum.map((v: unknown) => JSON.stringify(v)).join("|");
  if (p.anyOf) return p.anyOf.map(signature).join("|");
  if (p.type === "array") return "Array<" + signature(p.items ?? {}) + ">";
  if (p.type === "object")
    return (
      "{" +
      Object.entries(p.properties ?? {})
        .map(
          ([k, v]) =>
            k + (p.required?.includes(k) ? "" : "?") + ":" + signature(v),
        )
        .join(", ") +
      "}"
    );
  return p.type === "integer" ? "number" : (p.type ?? "unknown");
}
export function search(
  a: Record<string, unknown>,
  access: Scope = all,
  limits = tiers.global,
) {
  const found = index.filter(
    (t) =>
      access.allowed.has(t.service + "." + t.name) &&
      (!a.service || normalize(String(a.service)) === normalize(t.service)) &&
      (!a.tool || normalize(String(a.tool)) === normalize(t.name)) &&
      (!a.query ||
        [t.service, t.name, t.description, t.title]
          .join(" ")
          .toLowerCase()
          .includes(String(a.query).toLowerCase())),
  );
  return JSON.stringify({
    limits: { ...limits, codeMode },
    notice: access.notice || undefined,
    services: Object.fromEntries(
      [...new Set(found.map((t) => t.service))].map((s) => [s, protection[s]]),
    ),
    tools: found.map((t) => ({
      signature:
        "hub." +
        normalize(t.service) +
        "." +
        normalize(t.name) +
        "(args: " +
        signature(t.inputSchema) +
        ")",
      title: t.title,
      ...(a.detail ? t : {}),
    })),
  });
}
type Image = { type: "image"; mimeType: string; data: string };
const encoder = new TextEncoder();
export function strip(result: any, images: Image[]) {
  const content = result.content.map((b: any) => {
    if (b.type !== "image") return b;
    const index = images.length < 4 ? images.push(b) - 1 : null;
    return { kind: "image", mimeType: b.mimeType, index };
  });
  const json = JSON.stringify({ ...result, content });
  if (encoder.encode(json).length <= 65536) return json;
  const small = {
    truncated: true,
    content: content.filter((b: any) => b.kind === "image"),
  };
  const text = content
    .filter((b: any) => b.type === "text")
    .map((b: any) => b.text)
    .join("\n");
  const clipped = JSON.stringify({
    ...small,
    content: [
      ...small.content,
      {
        type: "text",
        text: new TextDecoder().decode(encoder.encode(text).slice(0, 10000)),
      },
    ],
  });
  if (encoder.encode(clipped).length > 65536)
    throw Error("Tool response too large");
  return clipped;
}
export async function run(
  env: Env,
  ipHash: string,
  code: string,
  invoke: (
    e: Entry,
    tool: string,
    args: object,
    signal: AbortSignal,
  ) => Promise<Response>,
  access: Scope = all,
) {
  if (!access.allowed.size) throw Error("No tools available in this endpoint");
  if (!ipHash || typeof code !== "string" || encoder.encode(code).length > 8192)
    throw Error("Invalid code or configuration");
  const permit = await env.LEDGER.get(env.LEDGER.idFromName("global")).fetch(
    "https://internal/code",
    { method: "POST", body: ipHash },
  );
  if (!permit.ok || (await permit.json()) !== true)
    throw Error("Code budget unavailable");
  const images: Image[] = [];
  const { quickjs } = await import("./quickjs");
  const signal = AbortSignal.timeout(25000);
  const text = await quickjs.run(
    code,
    async (s, t, args) => {
      if (normalize(t) === feedbackTool.name)
        throw Error("submit_feedback forbidden");
      const e = resolve(catalog, s, (x) => x.slug);
      const target = resolve(
        index.filter((x) => x.service === e.slug),
        t,
        (x) => x.name,
      );
      if (!access.allowed.has(e.slug + "." + target.name))
        throw Error("Tool not allowed in this endpoint");
      const response = await invoke(e, target.name, args, signal);
      if (!response.ok) throw Error("Tool unavailable: " + response.status);
      const msg = await response.json<any>();
      if (msg.result?.isError) throw Error("Tool failed");
      if (msg.error || !Array.isArray(msg.result?.content))
        throw Error("Invalid tool response");
      return strip(msg.result, images);
    },
    signal,
    access.map,
  );
  return { content: [{ type: "text", text }, ...images] };
}
