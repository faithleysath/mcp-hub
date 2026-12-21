import { MetaError } from "./errors";
import index from "../../catalog/tools.json";
import { catalog, type Entry } from "../../catalog";
import { feedbackTool, tools, searchArgs } from "../../shared/tools";
import { codeMode, protection, tiers } from "../../shared/policy";
import type { Env } from "../env";
import { scope, type Scope } from "../mcp/scope";
const all = scope();
export { hub } from "../../shared/tools";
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
    case "tools/list": {
      const services = Object.keys(access.map);
      const overview = catalog
        .filter((e) => services.includes(e.slug))
        .map(
          (e) => `${e.slug}（${e.name}，${access.map[e.slug].length} 个工具）`,
        )
        .join("、");
      return {
        tools: tools.map((tool) => {
          if (tool.name === "search_tools")
            return {
              ...tool,
              description:
                tool.description +
                " 当前可用服务：" +
                (overview || "无") +
                "。",
            };
          if (tool.name === "run_code") {
            const example = index.find(
              (t) =>
                access.allowed.has(t.service + "." + t.name) &&
                !(
                  "required" in t.inputSchema && t.inputSchema.required?.length
                ),
            );
            if (!example) return tool;
            return {
              ...tool,
              description:
                tool.description +
                ` 示例：return await hub.${normalize(example.service)}.${normalize(example.name)}({})`,
            };
          }
          if (tool.name !== feedbackTool.name) return tool;
          return {
            ...tool,
            inputSchema: {
              ...tool.inputSchema,
              properties: {
                ...tool.inputSchema.properties,
                service: services.length
                  ? { type: "string", enum: services }
                  : { not: {} },
              },
            },
          };
        }),
      };
    }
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
    throw new MetaError(
      matches.length ? "Ambiguous name" : "Unknown service or tool",
    );
  return matches[0];
}
function signature(p: any, depth = 4): string {
  if (depth < 0) return "unknown";
  if (p.const !== undefined) return JSON.stringify(p.const);
  if (p.enum) return p.enum.map((v: unknown) => JSON.stringify(v)).join("|");
  if (p.anyOf) return p.anyOf.map((x: any) => signature(x, depth)).join("|");
  if (p.type === "array")
    return "Array<" + signature(p.items ?? {}, depth - 1) + ">";
  if (p.type === "object")
    return (
      "{" +
      Object.entries(p.properties ?? {})
        .map(
          ([k, v]) =>
            k +
            (p.required?.includes(k) ? "" : "?") +
            ":" +
            signature(v, depth - 1),
        )
        .join(", ") +
      "}"
    );
  return p.type === "integer" ? "number" : (p.type ?? "unknown");
}
export function search(
  input: unknown,
  access: Scope = all,
  limits = tiers.global,
) {
  const parsed = searchArgs.safeParse(input);
  if (!parsed.success)
    throw new MetaError(
      "Invalid search_tools arguments: check types and remove unknown fields",
    );
  const a = parsed.data;
  const fold = (s: string) => normalize(s.toLowerCase());
  const terms = fold(a.query ?? "")
    .split(/\s+/)
    .filter(Boolean);
  const found = index.filter((t) => {
    if (
      !access.allowed.has(t.service + "." + t.name) ||
      (a.service && fold(a.service) !== fold(t.service)) ||
      (a.tool && fold(a.tool) !== fold(t.name))
    )
      return false;
    const haystack = fold(
      [t.service, t.name, t.description, t.title].join(" "),
    );
    return terms.every((term) => haystack.includes(term));
  });
  return {
    limits: { ...limits, codeMode },
    ...(access.notice ? { notice: access.notice } : {}),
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
        "): Promise<" +
        signature(t.outputSchema ?? {}, 3) +
        ">",
      title: t.title,
      ...(a.detail ? t : {}),
    })),
  };
}
type Image = { type: "image"; mimeType: string; data: string };
const encoder = new TextEncoder();
export function strip(result: any, images: Image[], raw = false) {
  const content = result.content.map((b: any) => {
    if (b.type !== "image") return b;
    const index = images.length < 4 ? images.push(b) - 1 : null;
    return { kind: "image", mimeType: b.mimeType, index };
  });
  const attachments = content.filter((b: any) => b.kind === "image");
  const blocks = content.filter((b: any) => b.kind !== "image");
  let value = result.structuredContent;
  if (!raw && value === undefined) {
    if (blocks.length === 1 && blocks[0].type === "text") {
      value = blocks[0].text;
      try {
        value = JSON.parse(value);
      } catch {
        /* Plain text. */
      }
    } else value = blocks.length ? { content: blocks } : {};
  }
  const json = JSON.stringify(
    raw
      ? { ...result, content }
      : attachments.length
        ? {
            ...(value && typeof value === "object" && !Array.isArray(value)
              ? value
              : { value }),
            images: attachments,
          }
        : value,
  );
  if (encoder.encode(json).length <= 65536) return json;
  const note =
    "Tool response exceeds 64 KiB; narrow the query or request fewer items.";
  return JSON.stringify({
    truncated: true,
    notice: note,
    ...(raw ? { content: [{ type: "text", text: note }] } : {}),
  });
}
export function success(
  structuredContent: Record<string, unknown>,
  images: Image[] = [],
) {
  return {
    structuredContent,
    content: [
      { type: "text", text: JSON.stringify(structuredContent) },
      ...images,
    ],
  };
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
  parent?: AbortSignal,
) {
  if (typeof code === "string" && encoder.encode(code).length > 8192)
    throw new MetaError("Code exceeds 8 KiB");
  if (!access.allowed.size)
    throw new MetaError("No tools available in this endpoint");
  if (!ipHash || typeof code !== "string")
    throw new MetaError("Invalid code or configuration");
  const stop = new AbortController();
  const signal = AbortSignal.any([
    AbortSignal.timeout(25000),
    stop.signal,
    ...(parent ? [parent] : []),
  ]);
  if (signal.aborted) throw new MetaError("Timeout");
  try {
    const permit = await env.LEDGER.get(env.LEDGER.idFromName("global")).fetch(
      "https://internal/code",
      { method: "POST", body: ipHash, signal },
    );
    if (signal.aborted) throw new MetaError("Timeout");
    if (!permit.ok || (await permit.json()) !== true)
      throw new MetaError("Code budget unavailable");
    const images: Image[] = [];
    const { quickjs } = await import("./quickjs");
    const output = await quickjs.run(
      code,
      async (s, t, args, raw) => {
        if (normalize(t) === feedbackTool.name)
          throw new MetaError("submit_feedback forbidden");
        const e = resolve(catalog, s, (x) => x.slug);
        const target = resolve(
          index.filter((x) => x.service === e.slug),
          t,
          (x) => x.name,
        );
        if (!access.allowed.has(e.slug + "." + target.name))
          throw new MetaError("Tool not allowed in this endpoint");
        if (!args || typeof args !== "object" || Array.isArray(args))
          return null;
        const response = await invoke(e, target.name, args, signal);
        if ([400, 404, 422].includes(response.status)) return null;
        if (!response.ok)
          throw new MetaError("Tool unavailable: " + response.status);
        const msg = await response.json<any>();
        if (msg.result?.isError || msg.error) {
          if (
            [429, 401, 403, 503].includes(msg.error?.code) ||
            /\b429\b|rate.?limit|budget|quota|maintenance|额度|流量已用完|维护|限流|频繁|转写正在使用中，请稍后再试|媒体服务暂不可用/i.test(
              JSON.stringify(msg.error ?? msg.result),
            )
          )
            throw new MetaError("Tool blocked by policy");
          return null;
        }
        if (!Array.isArray(msg.result?.content))
          throw new MetaError("Invalid tool response");
        return strip(msg.result, images, raw);
      },
      signal,
      access.map,
    );
    return success(output, images);
  } finally {
    stop.abort();
  }
}
