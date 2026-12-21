import index from "../../catalog/tools.json";
import { catalog, type Entry } from "../../catalog";
import { feedbackTool, tools } from "../../shared/tools";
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
