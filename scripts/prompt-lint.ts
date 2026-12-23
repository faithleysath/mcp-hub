import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { feedbackTool, tools as hubTools } from "../shared/tools";
import { hubTools as scopedTools, signature } from "../gateway/codemode";
import { services } from "../shared/services";
import { scope } from "../gateway/mcp/scope";
const bytes = (text: string) => Buffer.byteLength(text, "utf8");
import { protocol } from "../gateway/mcp/protocol";
import { listReadApis } from "../servers/tomato-novel/read-apis";
import { listTemplates } from "../servers/netease-music/read-apis";

export const PROMPT_HYGIENE_SERVICES = [
  "tomato-novel",
  "netease-music",
  "bilibili",
] as const;

export const PROMPT_LIMITS = {
  hub: {
    instructions: 240,
    toolDescription: 336,
    paramDescription: 80,
  },
  service: {
    instructions: 720,
    toolDescription: 240,
    paramDescription: 96,
  },
} as const;

export const FORBIDDEN_TERMS: readonly string[] = [
  "免签",
  "本机实测",
  "实测",
  "WASM",
  "归一化",
  "DO SQLite",
  "signature-free",
  "signatureless",
  "unsigned request",
  "no signing required",
  "without signing",
  "no signature required",
  "locally tested",
  "locally verified",
  "verified locally",
  "tested locally",
  "WebAssembly",
  "normalize",
  "normalization",
  "normalise",
  "normalisation",
  "Durable Object SQLite",
  "Durable Objects SQLite",
];

type SchemaNode = {
  enum?: unknown[];
  type?: string | string[];
  description?: string;
  default?: unknown;
  minimum?: number;
  maximum?: number;
  required?: string[];
  properties?: Record<string, SchemaNode>;
  items?: SchemaNode;
  additionalProperties?: boolean | SchemaNode;
};

export type PromptTool = {
  service?: string;
  name: string;
  title?: string;
  description?: string;
  inputSchema?: SchemaNode;
  outputSchema?: SchemaNode;
};

export type PromptMeta = Record<
  string,
  {
    serverInfo?: unknown;
    instructions?: string;
  }
>;

function collectFieldNames(schema: SchemaNode | undefined, out: Set<string>) {
  if (!schema || typeof schema !== "object") return;
  if (schema.properties && typeof schema.properties === "object") {
    for (const [k, v] of Object.entries(schema.properties)) {
      out.add(k);
      collectFieldNames(v, out);
    }
  }
  if (schema.items) collectFieldNames(schema.items, out);
}

function promotedMatchers(paths: readonly string[]) {
  return paths.map((tpl) => {
    const escaped = tpl
      .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      .replace(/\\\{[^}]+\\\}/g, "[^/]+");
    return { tpl, re: new RegExp(`^${escaped}$`) };
  });
}

const placeholder =
  /^(?:要查询的内容|查询内容|查询类型|操作类型|要执行的操作|操作|参数描述|待补充|todo|tbd|placeholder|action|action type|query type|what to retrieve|what to fetch|query content|what to query|content to query|the action to perform|action to perform|parameter description)[.。]?$/i;

function checkForbidden(label: string, text: string, errors: string[]) {
  if (placeholder.test(text.trim())) errors.push(label + ": placeholder");
  const lower = text.toLowerCase();
  for (const term of FORBIDDEN_TERMS) {
    if (lower.includes(term.toLowerCase())) {
      errors.push(`${label}: forbidden-term (${term})`);
    }
  }
}

function checkPromotedPaths(
  label: string,
  text: string,
  matchers: ReturnType<typeof promotedMatchers>,
  errors: string[],
) {
  const found = text.match(/\/api\/v1\/[^\s，。；、）】)"'<>]+/g) ?? [];
  for (const raw of found) {
    const cleaned = raw.replace(/[.,;:!?]+$/, "");
    for (const { tpl, re } of matchers) {
      if (re.test(cleaned)) {
        errors.push(`${label}: promoted-path (${cleaned} -> ${tpl})`);
      }
    }
  }
}

function checkSchemaParams(
  label: string,
  schema: SchemaNode | undefined,
  maxParamDesc: number,
  matchers: ReturnType<typeof promotedMatchers> | null,
  errors: string[],
) {
  if (!schema || typeof schema !== "object") return;
  const required = new Set(schema.required ?? []);
  if (schema.properties && typeof schema.properties === "object") {
    for (const [key, prop] of Object.entries(schema.properties)) {
      const pLabel = `${label}.${key}`;
      const desc = prop?.description;
      if (typeof desc === "string") {
        if (!desc.trim()) {
          errors.push(`${pLabel}: param-empty`);
        } else {
          if (bytes(desc) > maxParamDesc) {
            errors.push(
              `${pLabel}: param-too-long (${bytes(desc)}>${maxParamDesc})`,
            );
          }
          if ("default" in prop && prop.default !== undefined) {
            if (/默认|\bdefault\b/i.test(desc)) {
              errors.push(`${pLabel}: schema-dup-default`);
            }
          }
          if ("minimum" in prop || "maximum" in prop) {
            if (
              /范围|最大|最小|上限|\b(?:range|min(?:imum)?|max(?:imum)?|at least|at most|up to|between)\b|\d+\s*(?:[–—~\-]|to)\s*\d+/i.test(
                desc,
              )
            ) {
              errors.push(`${pLabel}: schema-dup-range`);
            }
          }
          if (required.has(key)) {
            if (/必填|必须提供|\brequired\b/i.test(desc)) {
              errors.push(`${pLabel}: schema-dup-required`);
            }
          }
          checkForbidden(pLabel, desc, errors);
          if (matchers) checkPromotedPaths(pLabel, desc, matchers, errors);
        }
      }
      checkSchemaParams(pLabel, prop, maxParamDesc, matchers, errors);
    }
  }
  if (schema.items) {
    checkSchemaParams(
      `${label}[]`,
      schema.items,
      maxParamDesc,
      matchers,
      errors,
    );
  }
}

function referenceNames(tools: PromptTool[]) {
  const known = new Set<string>(hubTools.map((t) => t.name));
  for (const t of tools) {
    known.add(t.name);
    collectFieldNames(t.inputSchema, known);
    collectFieldNames(t.outputSchema, known);
  }
  return known;
}

const metadata = new Set([
  "freshness",
  "truncated",
  "next_offset",
  "next_cursor",
  "next_page",
  "has_more",
  "message",
  "notice",
]);

function checkContract(label: string, tool: PromptTool, errors: string[]) {
  const input = tool.inputSchema?.properties ?? {};
  for (const [key, prop] of Object.entries(input)) {
    if (!prop.description?.trim())
      errors.push(label + "." + key + ": missing-param-desc");
  }
  if ("count" in input) errors.push(label + ": use limit instead of count");
  const output = tool.outputSchema?.properties ?? {};
  // Only business properties are governed here. MCP envelopes and OAuth are protocol-owned.
  if (
    PROMPT_HYGIENE_SERVICES.some((s) => label.startsWith(s + ".")) &&
    tool.name !== "submit_feedback"
  ) {
    const check = (node: any) => {
      if (!node || typeof node !== "object") return;
      for (const k of Object.keys(node.properties ?? {}))
        if (
          !/^[a-z][a-z0-9_]*$/.test(k) ||
          ["alias_of", "promoted", "include_aliases"].includes(k)
        )
          errors.push(label + ": invalid business field " + k);
      Object.values(node).forEach(check);
    };
    check(tool.inputSchema);
    check(tool.outputSchema);
  }
  if (!Object.keys(output).some((k) => !metadata.has(k)))
    errors.push(label + ": empty-output-schema");
  for (const key of ["offset", "cursor"]) {
    const next = "next_" + key;
    // Paragraph summaries report a terminal null when capped, never a resumable offset.
    if (next === "next_offset" && output[next]?.type === "null") continue;
    if (next in output && !(key in input))
      errors.push(label + ": asymmetric-pagination (" + next + ")");
  }
}

export function lintPromptGroup(options: {
  scope: string;
  instructions: string;
  tools: PromptTool[];
  limits: (typeof PROMPT_LIMITS)["hub"] | (typeof PROMPT_LIMITS)["service"];
  mounted?: Record<string, string[]>;
  promotedPaths?: readonly string[];
}): string[] {
  const { scope, instructions, tools, limits, promotedPaths } = options;
  const errors: string[] = [];
  const matchers = promotedPaths ? promotedMatchers(promotedPaths) : null;

  const known = referenceNames(tools);
  for (const [slug, names] of Object.entries(options.mounted ?? {})) {
    known.add(slug.replaceAll("-", "_"));
    for (const name of names) known.add(name);
  }
  function checkRefs(label: string, value: string) {
    const tokens = value.match(/\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g) ?? [];
    for (const token of new Set(tokens)) {
      if (!known.has(token))
        errors.push(label + ": dead-tool-ref (" + token + ")");
    }
  }
  if (!instructions || !instructions.trim()) {
    errors.push(`${scope}.instructions: empty`);
  } else {
    if (bytes(instructions) > limits.instructions) {
      errors.push(
        `${scope}.instructions: too-long (${bytes(instructions)}>${limits.instructions})`,
      );
    }
    checkForbidden(`${scope}.instructions`, instructions, errors);
    checkRefs(`${scope}.instructions`, instructions);
    if (matchers) {
      checkPromotedPaths(
        `${scope}.instructions`,
        instructions,
        matchers,
        errors,
      );
    }
  }

  for (const tool of tools) {
    const tLabel = `${scope}.${tool.name}`;
    checkContract(tLabel, tool, errors);
    if (tool.title) checkForbidden(tLabel + ".title", tool.title, errors);
    const desc = tool.description ?? "";
    if (!desc.trim()) {
      errors.push(`${tLabel}: tool-empty`);
    } else {
      if (tool.title && desc.trim() === tool.title.trim()) {
        errors.push(`${tLabel}: tool-equals-title`);
      }
      if (bytes(desc) > limits.toolDescription) {
        errors.push(
          `${tLabel}: tool-too-long (${bytes(desc)}>${limits.toolDescription})`,
        );
      }
      checkForbidden(tLabel, desc, errors);
      checkRefs(tLabel, desc);
      if (matchers) checkPromotedPaths(tLabel, desc, matchers, errors);
    }
    checkSchemaParams(
      tLabel,
      tool.inputSchema,
      limits.paramDescription,
      matchers,
      errors,
    );
  }

  return errors;
}

export function getHubPromptSnapshot(): {
  instructions: string;
  tools: PromptTool[];
} {
  const wire = protocol(
    { kind: "hub", slug: "hub", tools: [] } as any,
    "2025-11-25",
    false,
  );
  const init = wire.control("initialize", {
    map: {},
    allowed: new Set(),
    notice: "",
  } as any) as { instructions: string };
  return {
    instructions: init.instructions,
    tools: hubTools as unknown as PromptTool[],
  };
}

export function lintAllPrompts(options: {
  meta: PromptMeta;
  catalogTools: PromptTool[];
  hub?: { instructions: string; tools: PromptTool[] };
  services?: readonly string[];
  promotedPaths?: readonly string[];
}): string[] {
  const hub = options.hub ?? getHubPromptSnapshot();
  const targetServices = options.services ?? PROMPT_HYGIENE_SERVICES;
  const promotedPaths = options.promotedPaths ?? [];
  const errors: string[] = [];

  errors.push(
    ...lintPromptGroup({
      scope: "hub",
      instructions: hub.instructions,
      tools: hub.tools,
      limits: PROMPT_LIMITS.hub,
    }),
  );

  for (const t of listReadApis().items)
    checkForbidden("tomato-novel.read-apis." + t.api_id, t.title, errors);
  for (const t of listTemplates().results)
    checkForbidden("netease-music.read-apis." + t.api_id, t.title, errors);

  for (const [service, items] of [
    ["tomato-novel", listReadApis().items],
    ["netease-music", listTemplates().results],
  ] as const) {
    const call = options.catalogTools.find(
      (t) => t.service === service && t.name === "call_read_api",
    );
    if (
      call &&
      JSON.stringify(call.inputSchema?.properties?.api_id?.enum) !==
        JSON.stringify(items.map((t) => t.api_id))
    )
      errors.push(service + ": template enum drift");
  }
  const all = scope();
  for (const slug of [undefined, ...services.map((s) => s.slug)]) {
    const access = slug ? scope({ services: [slug] }) : all;
    errors.push(
      ...lintPromptGroup({
        scope: "hub:" + (slug ?? "all"),
        instructions: hub.instructions,
        tools: scopedTools(access).tools as PromptTool[],
        mounted: access.map,
        limits: PROMPT_LIMITS.hub,
      }),
    );
  }

  for (const tool of options.catalogTools) {
    const label = tool.service + "." + tool.name;
    const input = signature(tool.inputSchema ?? {});
    const output = signature(tool.outputSchema ?? {}, label);
    if (/(?<!")\bunknown\b(?!")/.test(input + output))
      errors.push(label + ": signature-unknown");
    const emptyArgs =
      input === "{}" && tool.inputSchema?.additionalProperties === false;
    if ((!emptyArgs && input.includes("{}")) || output.includes("{}"))
      errors.push(label + ": signature-empty-object");
  }

  for (const slug of targetServices) {
    const svcTools = options.catalogTools.filter((t) => t.service === slug);
    const instructions = options.meta[slug]?.instructions ?? "";
    errors.push(
      ...lintPromptGroup({
        scope: slug,
        instructions,
        tools: [...svcTools, feedbackTool],
        limits: PROMPT_LIMITS.service,
        promotedPaths: slug === "tomato-novel" ? promotedPaths : undefined,
      }),
    );
  }

  return errors;
}

function readCatalogFromGitIndex(): {
  meta: PromptMeta;
  catalogTools: PromptTool[];
} {
  const metaText = execFileSync("git", ["show", ":catalog/meta.json"], {
    encoding: "utf8",
  });
  const toolsText = execFileSync("git", ["show", ":catalog/tools.json"], {
    encoding: "utf8",
  });
  return {
    meta: JSON.parse(metaText) as PromptMeta,
    catalogTools: JSON.parse(toolsText) as PromptTool[],
  };
}

function readCatalogFromDisk(): {
  meta: PromptMeta;
  catalogTools: PromptTool[];
} {
  return {
    meta: JSON.parse(readFileSync("catalog/meta.json", "utf8")) as PromptMeta,
    catalogTools: JSON.parse(
      readFileSync("catalog/tools.json", "utf8"),
    ) as PromptTool[],
  };
}

if (import.meta.main) {
  const staged = process.argv.includes("--staged");
  const { meta, catalogTools } = staged
    ? readCatalogFromGitIndex()
    : readCatalogFromDisk();
  const errors = lintAllPrompts({ meta, catalogTools });
  if (errors.length) {
    console.error(
      "Prompt lint failed:\n" + errors.map((e) => `  - ${e}`).join("\n"),
    );
    process.exit(1);
  }
}
