import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { tools as hubTools } from "../shared/tools";
import { protocol } from "../gateway/mcp/protocol";
import { promotedReadApiPaths } from "../servers/tomato-novel/read-apis";

/**
 * Services subject to strict MCP prompt hygiene lint.
 * Append another service slug (e.g., "bilibili", "netease-music") once tuned.
 */
export const PROMPT_HYGIENE_SERVICES: readonly string[] = ["tomato-novel","netease-music"];

export const PROMPT_LIMITS = {
  hub: {
    instructions: 150,
    toolDescription: 230,
    paramDescription: 75,
  },
  service: {
    instructions: 500,
    toolDescription: 120,
    paramDescription: 55,
  },
} as const;

export const FORBIDDEN_TERMS: readonly string[] = [
  "免签",
  "本机实测",
  "WASM",
  "归一化",
  "DO SQLite",
];

type SchemaNode = {
  type?: string | string[];
  description?: string;
  default?: unknown;
  minimum?: number;
  maximum?: number;
  required?: string[];
  properties?: Record<string, SchemaNode>;
  items?: SchemaNode;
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

function checkForbidden(label: string, text: string, errors: string[]) {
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
          if (desc.length > maxParamDesc) {
            errors.push(`${pLabel}: param-too-long (${desc.length}>${maxParamDesc})`);
          }
          if ("default" in prop && prop.default !== undefined) {
            if (/默认|\bdefault\b/i.test(desc)) {
              errors.push(`${pLabel}: schema-dup-default`);
            }
          }
          if ("minimum" in prop || "maximum" in prop) {
            if (/范围|最大|最小|上限|\d+\s*[–\-~]\s*\d+/.test(desc)) {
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
    checkSchemaParams(`${label}[]`, schema.items, maxParamDesc, matchers, errors);
  }
}

function checkDeadToolRefs(
  label: string,
  instructions: string,
  tools: PromptTool[],
  errors: string[],
) {
  const knownTools = new Set(tools.map((t) => t.name));
  const knownFields = new Set<string>();
  for (const t of tools) {
    collectFieldNames(t.inputSchema, knownFields);
    collectFieldNames(t.outputSchema, knownFields);
  }
  const tokens = instructions.match(/\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g) ?? [];
  const seen = new Set<string>();
  for (const tok of tokens) {
    if (seen.has(tok)) continue;
    seen.add(tok);
    if (!knownTools.has(tok) && !knownFields.has(tok)) {
      errors.push(`${label}: dead-tool-ref (${tok})`);
    }
  }
}

export function lintPromptGroup(options: {
  scope: string;
  instructions: string;
  tools: PromptTool[];
  limits: (typeof PROMPT_LIMITS)["hub"] | (typeof PROMPT_LIMITS)["service"];
  promotedPaths?: readonly string[];
}): string[] {
  const { scope, instructions, tools, limits, promotedPaths } = options;
  const errors: string[] = [];
  const matchers = promotedPaths ? promotedMatchers(promotedPaths) : null;

  if (!instructions || !instructions.trim()) {
    errors.push(`${scope}.instructions: empty`);
  } else {
    if (instructions.length > limits.instructions) {
      errors.push(
        `${scope}.instructions: too-long (${instructions.length}>${limits.instructions})`,
      );
    }
    checkForbidden(`${scope}.instructions`, instructions, errors);
    checkDeadToolRefs(`${scope}.instructions`, instructions, tools, errors);
    if (matchers) {
      checkPromotedPaths(`${scope}.instructions`, instructions, matchers, errors);
    }
  }

  for (const tool of tools) {
    const tLabel = `${scope}.${tool.name}`;
    const desc = tool.description ?? "";
    if (!desc.trim()) {
      errors.push(`${tLabel}: tool-empty`);
    } else {
      if (tool.title && desc.trim() === tool.title.trim()) {
        errors.push(`${tLabel}: tool-equals-title`);
      }
      if (desc.length > limits.toolDescription) {
        errors.push(
          `${tLabel}: tool-too-long (${desc.length}>${limits.toolDescription})`,
        );
      }
      checkForbidden(tLabel, desc, errors);
      if (matchers) checkPromotedPaths(tLabel, desc, matchers, errors);
    }
    checkSchemaParams(tLabel, tool.inputSchema, limits.paramDescription, matchers, errors);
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
  const promotedPaths = options.promotedPaths ?? promotedReadApiPaths;
  const errors: string[] = [];

  errors.push(
    ...lintPromptGroup({
      scope: "hub",
      instructions: hub.instructions,
      tools: hub.tools,
      limits: PROMPT_LIMITS.hub,
    }),
  );

  for (const slug of targetServices) {
    const svcTools = options.catalogTools.filter((t) => t.service === slug);
    const instructions = options.meta[slug]?.instructions ?? "";
    errors.push(
      ...lintPromptGroup({
        scope: slug,
        instructions,
        tools: svcTools,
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
    console.error("Prompt lint failed:\n" + errors.map((e) => `  - ${e}`).join("\n"));
    process.exit(1);
  }
}
