import { catalog, meta } from "../../catalog";
import index from "../../catalog/tools.json";
import { hub } from "../../shared/tools";
import {
  makePlatformTools,
  reservedPlatformName,
} from "../../shared/platform-tools";
import { hubTools, withReceipt } from "../codemode";
import { HUB_INSTRUCTIONS } from "../codemode/prompts";
import type { Scope } from "./scope";

export const modern = "2026-07-28";
const legacy: [string, ...string[]] = [
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05",
  "2024-10-07",
];
const supported = [modern, ...legacy];
const prefix = "io.modelcontextprotocol/";
import type { RuntimeEntry } from "./runtime";
type Endpoint = RuntimeEntry | typeof hub;
export const companionNames = new Set([
  "put_file",
  "fetch_file",
  "create_upload",
  "complete_upload",
  "get_file",
  "create_link",
]);
const platformCompanions = makePlatformTools(false);
const files = catalog.find((e) => e.slug === "files")!;
export function directTools(e: RuntimeEntry, access: Scope) {
  const companions = platformCompanions.map((t) => ({
    def: withReceipt({ ...t, id: "hub." + t.name, service: hub.slug }),
    owner: hub,
  }));
  if (e.kind === "upstream") {
    if (
      reservedPlatformName(e.slug) ||
      e.tools.some((t) => reservedPlatformName(t.name))
    )
      throw Error("平台工具名冲突");
    return [...e.tools.map((def) => ({ def, owner: e })), ...companions];
  }
  const own = index
    .filter((t) => t.service === e.slug)
    .map((def) => ({ def, owner: e }));
  if (e.fileIO) {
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
    ...own.map(({ def, owner }) => ({ def: withReceipt(def), owner })),
    ...companions,
  ];
}
type Rpc = { method: string; params?: Record<string, unknown> };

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
  const meta = object(params?._meta) ? params._meta : undefined;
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
  const mismatch = () => invalid(-32020, "请求头与调用不一致");
  const unsupported = (requested: string) =>
    invalid(-32022, "不支持该协议版本", { supported, requested });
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
    return invalid(-32602, "协议元数据缺失或无效");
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
    return invalid(-32602, "工具参数必须是对象");
  return modern;
}

export function protocol(e: Endpoint, version: string) {
  const { serverInfo, instructions } =
    e.kind === "hub"
      ? {
          serverInfo: { name: "mcp-hub", version: "3" },
          instructions: HUB_INSTRUCTIONS,
        }
      : e.kind === "upstream"
        ? e
        : meta[e.slug];
  const capabilities = { tools: {} };
  const current = version === modern;
  const structured = version >= "2025-06-18";
  function result(value: Record<string, unknown>, cacheable = false) {
    if (!current) return value;
    return {
      ...value,
      resultType: "complete",
      _meta: {
        ...(object(value._meta) ? value._meta : {}),
        [prefix + "serverInfo"]: serverInfo,
      },
      ...(cacheable
        ? {
            ttlMs: 0,
            cacheScope: "private",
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
            : directTools(e, access).map(
                ({ def: { service: _, id: _id, ...tool } }) => tool,
              );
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
  function call(
    value: Record<string, unknown>,
    receipt?: {
      call_id: string;
      trace_id: string;
      duration_ms: number;
      sub_calls?: object[];
      folded?: number;
    },
    external = false,
  ) {
    if (receipt) {
      const content = Array.isArray(value.content) ? [...value.content] : [];
      if (external)
        content.push({
          type: "text",
          text: `[call] id=${receipt.call_id} trace=${receipt.trace_id} ms=${receipt.duration_ms}`,
        });
      else if (value.isError) {
        const detail = JSON.parse(content[0].text);
        content[0] = {
          type: "text",
          text: JSON.stringify({
            ...detail,
            call_id: receipt.call_id,
            trace_id: receipt.trace_id,
            call_meta: receipt,
          }),
        };
      } else if (object(value.structuredContent)) {
        const data = { ...value.structuredContent, call_meta: receipt };
        value = { ...value, structuredContent: data };
        content[0] = { type: "text", text: JSON.stringify(data) };
      }
      value = {
        ...value,
        content,
        ...(current
          ? {
              _meta: {
                ...(object(value._meta) ? value._meta : {}),
                "dev.isok/call": receipt,
              },
            }
          : {}),
      };
    }
    if (!current) {
      const { _meta, ...legacyResult } = value;
      value = legacyResult;
    }
    const { resultType, ttlMs, cacheScope, structuredContent, ...rest } = value;
    return result(
      structured &&
        (external || !value.isError) &&
        structuredContent !== undefined
        ? { ...rest, structuredContent }
        : rest,
    );
  }
  return { control, call };
}
