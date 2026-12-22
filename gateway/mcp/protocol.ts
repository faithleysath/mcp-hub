import type { Entry } from "../../catalog";
import index from "../../catalog/tools.json";
import tomato from "../../catalog/tomato.json";
import { feedbackTool, hub } from "../../shared/tools";
import { hubTools } from "../codemode";
import type { Scope } from "./scope";

export const modern = "2026-07-28";
const legacy = [
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
  "2024-10-07",
];
const supported = [modern, ...legacy];
const prefix = "io.modelcontextprotocol/";
type Endpoint = Entry | typeof hub;
type Rpc = { method: string; params?: Record<string, any> };

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function validCapabilities(value: unknown) {
  if (!object(value)) return false;
  const { roots, sampling, elicitation, experimental, extensions } = value;
  if (roots !== undefined && !object(roots)) return false;
  for (const [group, keys] of [
    [sampling, ["context", "tools"]],
    [elicitation, ["form", "url"]],
  ] as const) {
    if (
      group !== undefined &&
      (!object(group) ||
        keys.some((k) => group[k] !== undefined && !object(group[k])))
    )
      return false;
  }
  return [experimental, extensions].every(
    (map) =>
      map === undefined || (object(map) && Object.values(map).every(object)),
  );
}

function decodeName(value: string | null) {
  if (!value || !/^[ -~]+$/.test(value)) return null;
  if (!value.startsWith("=?base64?")) return value;
  if (!value.endsWith("?=")) return null;
  try {
    const encoded = value.slice(9, -2);
    const bytes = atob(encoded);
    if (btoa(bytes) !== encoded) return null;
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      Uint8Array.from(bytes, (c) => c.charCodeAt(0)),
    );
  } catch {
    return null;
  }
}

export function negotiate(
  headers: Headers,
  { method, params }: Rpc,
  id: string | number | null | undefined,
) {
  const header = headers.get("MCP-Protocol-Version");
  const meta = params?._meta;
  const version = meta?.[prefix + "protocolVersion"];
  const capabilities = meta?.[prefix + "clientCapabilities"];
  const invalid = (code: number, message: string, data?: object) =>
    Response.json(
      {
        jsonrpc: "2.0",
        id: modernRequest ? (id ?? undefined) : id,
        error: { code, message, data },
      },
      { status: 400 },
    );
  const mismatch = () => invalid(-32020, "Header mismatch");
  const unsupported = (requested: string) =>
    invalid(-32022, "Unsupported protocol version", { supported, requested });
  const modernRequest =
    header === modern ||
    version !== undefined ||
    capabilities !== undefined ||
    (header === null && (headers.has("Mcp-Method") || headers.has("Mcp-Name")));
  if (!modernRequest) {
    if (method === "initialize")
      return legacy.find((v) => v === params?.protocolVersion) ?? legacy[0];
    if (header !== null && !legacy.includes(header)) return unsupported(header);
    return header ?? "2025-03-26";
  }
  if (
    !header ||
    !/^\d{4}-\d{2}-\d{2}$/.test(header) ||
    !/^[!-~]+$/.test(method) ||
    method.includes(",") ||
    headers.get("Mcp-Method") !== method
  )
    return mismatch();
  if (typeof version !== "string" || !validCapabilities(capabilities))
    return invalid(-32602, "Required protocol metadata missing or invalid");
  if (version !== header) return mismatch();
  if (!supported.includes(version)) return unsupported(version);
  if (version !== modern) return mismatch();
  const named = ["tools/call", "resources/read", "prompts/get"].includes(
    method,
  );
  if (named || headers.has("Mcp-Name")) {
    const name = method === "resources/read" ? params?.uri : params?.name;
    if (
      !named ||
      typeof name !== "string" ||
      !name ||
      decodeName(headers.get("Mcp-Name")) !== name
    )
      return mismatch();
  }
  if (
    method === "tools/call" &&
    params?.arguments !== undefined &&
    !object(params.arguments)
  )
    return invalid(-32602, "Tool arguments must be an object");
  return modern;
}

export function protocol(e: Endpoint, version: string, privateView: boolean) {
  const serverInfo =
    e.kind === "service"
      ? tomato.serverInfo
      : e.kind === "hub"
        ? { name: "mcp-hub", version: "3" }
        : {
            name: e.kind === "remote" ? "bilibili-mcp" : e.slug,
            version: "1.0.0",
          };
  const capabilities = { tools: {} };
  const instructions =
    e.kind === "hub"
      ? "Start with search_tools to discover available tools. Use run_code to combine read-only calls and filter the results. Call submit_feedback only with the user's explicit consent."
      : e.kind === "service"
        ? tomato.instructions
        : undefined;
  const current = version === modern;
  const structured = version >= "2025-06-18";
  function result(value: Record<string, any>, cacheable = false) {
    if (!current) return value;
    return {
      ...value,
      resultType: "complete",
      _meta: { ...value._meta, [prefix + "serverInfo"]: serverInfo },
      ...(cacheable
        ? {
            ttlMs: privateView ? 0 : 60000,
            cacheScope: privateView ? "private" : "public",
          }
        : {}),
    };
  }
  function control(method: string, access: Scope) {
    switch (method) {
      case "initialize":
        return current
          ? undefined
          : {
              protocolVersion: version,
              capabilities,
              serverInfo,
              instructions,
            };
      case "ping":
        return current ? undefined : {};
      case "server/discover":
        return current
          ? result(
              { supportedVersions: supported, capabilities, instructions },
              true,
            )
          : undefined;
      case "resources/list":
        return result({ resources: [] }, true);
      case "prompts/list":
        return result({ prompts: [] }, true);
      case "tools/list": {
        const tools =
          e.kind === "hub"
            ? hubTools(access).tools
            : [
                ...index
                  .filter((t) => t.service === e.slug)
                  .map(({ service: _, ...tool }) => tool),
                feedbackTool,
              ];
        return result(
          {
            tools: structured
              ? tools
              : tools.map(
                  ({ name, description, inputSchema, annotations }) => ({
                    name,
                    description,
                    inputSchema,
                    ...(version >= "2025-03-26" ? { annotations } : {}),
                  }),
                ),
          },
          true,
        );
      }
    }
  }
  function call(value: Record<string, any>) {
    const { resultType, ttlMs, cacheScope, structuredContent, ...rest } = value;
    return result(
      structured && !value.isError && structuredContent !== undefined
        ? { ...rest, structuredContent }
        : rest,
    );
  }
  return { control, call };
}
