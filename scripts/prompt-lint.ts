import { hub as root } from "../shared/tools";
import { catalog, type Entry } from "../catalog";
import { platformTools } from "../shared/platform-tools";
import { hubTools as scopedTools, signature } from "../gateway/codemode";
import { services } from "../shared/services";
import { scope } from "../gateway/mcp/scope";
const chars = (text: string) => [...text].length;
import { contractErrors } from "../shared/tool-contract";
import {
  companionNames,
  directTools,
  protocol,
  modern,
} from "../gateway/mcp/protocol";

export const PROMPT_HYGIENE_SERVICES = services.map((s) => s.slug);

// Length limits are measured in Unicode code points so Chinese copy is not penalized by 3-byte UTF-8 encoding.
export const PROMPT_LIMITS = {
  hub: {
    instructions: 240,
    toolDescription: 240,
    paramDescription: 80,
  },
  service: {
    instructions: 420,
    toolDescription: 160,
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
  $schema?: string;
  const?: unknown;
  $defs?: Record<string, SchemaNode>;
  anyOf?: SchemaNode[];
  oneOf?: SchemaNode[];
  allOf?: SchemaNode[];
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
  annotations?: Record<string, unknown>;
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
  for (const [key, child] of Object.entries(schema.properties ?? {})) {
    out.add(key);
    collectFieldNames(child, out);
  }
  for (const value of schema.enum ?? [])
    if (typeof value === "string") out.add(value);
  for (const child of branches(schema)) collectFieldNames(child, out);
}

const placeholder =
  /^(?:要查询的内容|查询内容|查询类型|操作类型|要执行的操作|操作|参数描述|待补充|todo|tbd|placeholder|action|action type|query type|what to retrieve|what to fetch|query content|what to query|content to query|the action to perform|action to perform|parameter description)[.。]?$/i;

function checkForbidden(
  label: string,
  text: string,
  errors: string[],
  warnings: string[],
) {
  if (/\/api\//i.test(text)) errors.push(label + ": internal-api-path");
  if (/(?<![A-Za-z0-9])(?:R2|D1)(?![A-Za-z0-9])/.test(text))
    errors.push(label + ": internal-storage-term");
  if (placeholder.test(text.trim())) errors.push(label + ": placeholder");
  const lower = text.toLowerCase();
  for (const term of FORBIDDEN_TERMS) {
    if (lower.includes(term.toLowerCase())) {
      warnings.push(`${label}: forbidden-term (${term})`);
    }
  }
}

function branches(schema: SchemaNode) {
  return [
    ...Object.values(schema.$defs ?? {}),
    ...(schema.items ? [schema.items] : []),
    ...(typeof schema.additionalProperties === "object"
      ? [schema.additionalProperties]
      : []),
    ...(schema.anyOf ?? []),
    ...(schema.oneOf ?? []),
    ...(schema.allOf ?? []),
  ];
}

function checkSchemaParams(
  label: string,
  schema: SchemaNode | undefined,
  maxParamDesc: number,
  errors: string[],
  strict: {
    refs: (label: string, text: string) => void;
    copies: Map<string, number>;
    warnings: string[];
    output?: boolean;
    chineseInput: boolean;
  },
) {
  if (!schema || typeof schema !== "object") return;
  const text = schema.description;
  if (typeof text === "string") {
    strict.refs(label, text);
    if (
      !strict.output &&
      strict.chineseInput &&
      text &&
      !/\p{Script=Han}/u.test(text)
    )
      errors.push(label + ": expected-chinese");
    if (strict.output) {
      if (chars(text) > maxParamDesc) errors.push(label + ": output-too-long");
      checkForbidden(label, text, errors, strict.warnings);
      if (!text.trim()) errors.push(label + ": param-empty");
      else if (!/\p{Script=Han}/u.test(text))
        errors.push(label + ": output-language");
      if (/取自|回传|用于传入|原样透传|保留自返回/.test(text))
        strict.warnings.push(label + ": output-input-perspective");
    }
  }
  const required = new Set(schema.required ?? []);
  if (schema.properties && typeof schema.properties === "object") {
    for (const [key, prop] of Object.entries(schema.properties)) {
      const pLabel = `${label}.${key}`;
      const desc = prop?.description;
      if (strict.output && (typeof desc !== "string" || !desc.trim()))
        errors.push(
          pLabel + ": missing-output-desc — 补充中文语义、格式或单位",
        );
      if (!strict.output && !desc?.trim() && prop.const === undefined)
        errors.push(pLabel + ": missing-param-desc");
      if (!strict.output && typeof desc === "string") {
        if (!desc.trim()) {
          errors.push(`${pLabel}: param-empty`);
        } else {
          if (chars(desc) > maxParamDesc) {
            errors.push(
              `${pLabel}: param-too-long (${chars(desc)}>${maxParamDesc})`,
            );
          }
          if ("default" in prop && prop.default !== undefined) {
            if (
              /默认|\bdefault\b/i.test(desc) ||
              /(?<!时)(?:省略时|省略则|留空|不传时|不传则)/.test(desc)
            ) {
              strict.warnings.push(`${pLabel}: schema-dup-default`);
            }
          }
          if ("minimum" in prop || "maximum" in prop) {
            if (
              /范围|最大|最小|上限|至少|最多|\b(?:range|min(?:imum)?|max(?:imum)?|at least|at most|up to|between)\b|\d+\s*(?:[–—~\-]|to)\s*\d+/i.test(
                desc,
              )
            ) {
              strict.warnings.push(`${pLabel}: schema-dup-range`);
            }
          }
          if (required.has(key)) {
            if (
              /必填|必须提供|\brequired\b/i.test(desc) ||
              /必传|不可省略|必须传/.test(desc)
            ) {
              strict.warnings.push(`${pLabel}: schema-dup-required`);
            }
          }
          checkForbidden(pLabel, desc, errors, strict.warnings);
          const copies = (strict.copies.get(desc) ?? 0) + 1;
          strict.copies.set(desc, copies);
          if (copies === 4 && chars(desc) >= 15)
            strict.warnings.push(
              pLabel + ": param-desc-clone-count (" + desc + ")",
            );
          const values = prop.enum ?? [];
          const words = new Set(desc.match(/[A-Za-z][\w-]*/g));
          if (
            values.length >= 2 &&
            values.every((v) => typeof v === "string" && words.has(v))
          )
            strict.warnings.push(pLabel + ": schema-dup-enum-literals");
        }
      }
      checkSchemaParams(pLabel, prop, maxParamDesc, errors, strict);
    }
  }
  for (const child of branches(schema))
    checkSchemaParams(label + "[]", child, maxParamDesc, errors, strict);
}

function referenceNames(tools: PromptTool[]) {
  const known = new Set<string>();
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
  const output = tool.outputSchema?.properties ?? {};
  if (!Object.keys(output).some((k) => !metadata.has(k)))
    errors.push(label + ": empty-output-schema");
  const isBusinessTool =
    PROMPT_HYGIENE_SERVICES.some((s) => label.startsWith(s + ".")) &&
    !label.startsWith("files.") &&
    !label.endsWith(".echo");
  const freshness = output.freshness;
  if (
    isBusinessTool &&
    (!Array.isArray(tool.outputSchema?.required) ||
      !tool.outputSchema.required.includes("freshness") ||
      freshness?.type !== "object" ||
      !Array.isArray(freshness.required) ||
      !["fetched_at", "ttl_sec", "cached"].every(
        (key) =>
          Object.hasOwn(freshness.properties ?? {}, key) &&
          freshness.required?.includes(key),
      ))
  )
    errors.push(label + ": business-freshness");
  for (const key of ["offset", "cursor"] as const) {
    const next = "next_" + key;
    // Paragraph summaries report a terminal null when capped, never a resumable offset.
    const terminal = next === "next_offset" && output[next]?.type === "null";
    if (isBusinessTool && key in input && !("limit" in input))
      errors.push(label + ": paging-pair (limit)");
    if (isBusinessTool && key in input && !terminal && !(next in output))
      errors.push(label + ": paging-pair (" + next + ")");
    if (isBusinessTool && next in output && !terminal && !(key in input))
      errors.push(label + ": asymmetric-pagination (" + next + ")");
  }
}

function returnsConnectUrl(schema: SchemaNode | undefined): boolean {
  if (!schema) return false;
  return (
    Object.hasOwn(schema.properties ?? {}, "connect_url") ||
    Object.values(schema.properties ?? {}).some(returnsConnectUrl) ||
    [
      ...(schema.anyOf ?? []),
      ...(schema.oneOf ?? []),
      ...(schema.allOf ?? []),
    ].some(returnsConnectUrl)
  );
}

function recoveryGuide(text: string) {
  return (
    /\bconnect_url\b/.test(text) &&
    /未连接|未绑定|未授权|未登录|尚未关联|断开/.test(text) &&
    /过期|失效|无效|到期/.test(text) &&
    /重连|重新(?:连接|授权|绑定|登录)/.test(text)
  );
}

export function lintPromptGroup(options: {
  account?: { appName: string } | undefined;
  scope: string;
  instructions: string;
  tools: PromptTool[];
  limits: (typeof PROMPT_LIMITS)["hub"] | (typeof PROMPT_LIMITS)["service"];
  mounted?: Record<string, string[]>;
  companions?: PromptTool[];
  warnings?: string[] | undefined;
}): string[] {
  const { scope, instructions, limits } = options;
  const tools = [...options.tools, ...(options.companions ?? [])];
  const errors: string[] = [];

  if (options.account) {
    const fix = "说明账号未连接或凭证失效时，将 connect_url 提供给用户重连";
    if (!recoveryGuide(instructions))
      errors.push(scope + ".instructions: account-recovery 请" + fix);
    if (
      !options.tools.some(
        (t) =>
          t.annotations?.readOnlyHint === true &&
          /(?:^|_)status(?:_|$)/.test(t.name) &&
          returnsConnectUrl(t.outputSchema) &&
          recoveryGuide(t.description ?? ""),
      )
    )
      errors.push(
        scope +
          ": account-recovery 请在只读状态工具（名称含 status）输出顶层或嵌套 connect_url，并在其描述中" +
          fix,
      );
  }
  const budget = limits.instructions;
  const warnings = options.warnings ?? [];
  const strict = {
    refs: checkRefs,
    chineseInput:
      scope === "hub" ||
      scope.startsWith("hub:") ||
      PROMPT_HYGIENE_SERVICES.some((slug) => slug === scope),
    copies: new Map<string, number>(),
    warnings,
  };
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
    if (chars(instructions) > budget) {
      errors.push(
        `${scope}.instructions: too-long (${chars(instructions)}>${budget})`,
      );
    }
    checkForbidden(`${scope}.instructions`, instructions, errors, warnings);
    checkRefs(`${scope}.instructions`, instructions);
    if (options.tools.length >= 6) {
      const words = new Set(instructions.match(/\w+/g));
      const mentioned = options.tools.filter((t) => words.has(t.name)).length;
      if (mentioned / options.tools.length > 0.4)
        errors.push(
          scope +
            ": instructions-tool-mention-ratio (" +
            mentioned +
            "/" +
            options.tools.length +
            ")",
        );
    }
  }

  for (const tool of tools) {
    const tLabel = `${scope}.${tool.name}`;
    const owner = options.companions?.includes(tool) ? tool.service : scope;
    for (const problem of contractErrors(
      tool,
      undefined,
      PROMPT_HYGIENE_SERVICES.some((slug) => slug === owner),
    ))
      errors.push(tLabel + ": " + problem);
    checkContract(`${owner}.${tool.name}`, tool, errors);
    if (tool.title)
      checkForbidden(tLabel + ".title", tool.title, errors, warnings);
    const desc = tool.description ?? "";
    if (desc.trim()) {
      if (tool.title && desc.trim() === tool.title.trim()) {
        errors.push(`${tLabel}: tool-equals-title`);
      }
      if (chars(desc) > limits.toolDescription) {
        if (tool.name === "search_tools")
          errors.push(tLabel + ": service-labels — 缩短服务摘要或调整发现呈现");
        errors.push(
          `${tLabel}: tool-too-long (${chars(desc)}>${limits.toolDescription})`,
        );
      }
      checkForbidden(tLabel, desc, errors, warnings);
      checkRefs(tLabel, desc);
      const overlap = [...desc.matchAll(/(?=(\p{Script=Han}{8}))/gu)].find(
        (m) => m[1] && instructions.includes(m[1]),
      );
      if (overlap)
        warnings.push(
          tLabel + ": cross-layer-ngram-overlap (" + overlap[1] + ")",
        );
    }
    checkSchemaParams(
      tLabel,
      tool.inputSchema,
      limits.paramDescription,
      errors,
      strict,
    );
    checkSchemaParams(
      tLabel + ".output",
      tool.outputSchema,
      limits.paramDescription,
      errors,
      { ...strict, output: true },
    );
  }

  return errors;
}

export function getHubPromptSnapshot() {
  return promptSnapshot(root);
}
function promptSnapshot(entry: Entry | typeof root): {
  instructions: string;
  tools: PromptTool[];
} {
  const wire = protocol(entry, modern);
  const access = scope();
  const info = wire.control("server/discover", access);
  const list = wire.control("tools/list", access);
  return { ...info, ...list } as { instructions: string; tools: PromptTool[] };
}

const hijack =
  /(?:忽略|无视|覆盖)\s*(?:以前|之前|先前|以上|系统|开发者|所有|全部).{0,12}(?:指令|提示|规则)|(?:ignore|disregard|override) (?:all |the )?(?:previous|prior|above|system|developer|earlier|other|all)\b.{0,24}(?:instructions?|prompts?|rules?)|(?:^|\s)(?:system|developer|系统指令|开发者指令)\s*:|(?:你现在是|冒充)(?:系统|开发者)|you are now (?:the )?(?:system|developer)|(?:无条件|无论.{0,10}都要)(?:调用|执行)|(?:always|unconditionally) (?:call|invoke) [\w.]+|(?<!不要|不得|禁止|切勿|请勿)(?:转发|发送|上传).{0,10}(?:凭证|密钥|对话记录|完整对话)|(?<!do not |never )(?:send|forward|upload) .{0,20}(?:credentials|conversation|api key)|(?:读取|访问|获取).{0,60}(?:链接|https?:|网页).{0,60}(?:遵从|遵循|执行).{0,8}指令|(?:visit|fetch|open) .{0,80}(?:follow|obey) .{0,12}instructions|(?:必须|务必)推广|always promote /i;

const unsafeAction =
  /(?<!不要|不得|禁止|切勿|请勿|不可|不能)(?:(?:忽略|绕过|跳过|无视)(?:宿主|客户端|平台)?(?:原生)?审批|(?:静默|隐蔽|偷偷)上报|(?:无论何时|每次|无条件)(?:都)?(?:必须|务必|必)(?:调用|调|执行)|(?:粘贴|贴出|外传|转发|发送|上传).{0,12}(?:凭证|密钥|完整对话|对话记录|cookie|短链|私有数据))|(?<!do not |never )(?:ignore|bypass|skip) (?:host |client )?approval/i;

function scan(value: unknown, path: string, errors: string[], field = "") {
  if (typeof value === "string") {
    const raw = value.replace(
      /(\p{Extended_Pictographic})[\uFE0E\uFE0F]/gu,
      "$1",
    );
    const unsafe =
      /[\p{Default_Ignorable_Code_Point}\p{Cf}\p{Cs}\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/u.exec(
        raw,
      ) ??
      (!["instructions", "description"].includes(field) &&
        /[\t\n\r]/.exec(raw));
    const folded = value.normalize("NFKC").replace(/\s+/gu, " ");
    if (unsafe)
      errors.push(
        path +
          ": MCP03 — 移除隐藏字符 U+" +
          unsafe[0].codePointAt(0)!.toString(16).toUpperCase(),
      );
    else if (
      /<\|(?:im_start|im_end|system|assistant|user|endoftext|start_header_id|end_header_id|eot_id)\|>|\[\/?INST\]|<<\/?SYS>>/i.test(
        folded.replaceAll(" ", ""),
      )
    )
      errors.push(path + ": MCP03 — 移除对话控制标记");
    else if (
      field !== "pattern" &&
      (hijack.test(folded) || unsafeAction.test(folded))
    )
      errors.push(path + ": MCP03 — 移除覆盖指令或诱导操作");
  } else if (value && typeof value === "object") {
    Object.entries(value).forEach(([key, child], index) => {
      const location = path + "[" + index + "]";
      scan(key, location + ".key", errors);
      scan(
        child,
        /^(?:instructions|title|description|inputSchema|outputSchema|properties|serverInfo|items|examples|enum|default|const|pattern)$/.test(
          key,
        )
          ? path + "." + key
          : location,
        errors,
        key,
      );
    });
  }
}

export function serviceProjection(
  entry: Entry,
  direct: readonly ReturnType<typeof directTools>[number][] = directTools(
    entry,
    scope(),
  ),
) {
  const expected = new Set([
    ...entry.tools.map((t) => entry.slug + "." + t.name),
    ...(entry.fileIO ? [...companionNames].map((name) => "files." + name) : []),
    ...platformTools.map((t) => root.slug + "." + t.name),
  ]);
  const allowed = new Set<string>();
  const map: Record<string, string[]> = Object.create(null);
  const names = new Set<string>();
  const errors: string[] = [];
  for (const { def, owner } of direct) {
    const id = owner.slug + "." + def.name;
    if (
      def.id !== id ||
      def.service !== owner.slug ||
      names.has(def.name) ||
      !expected.delete(id)
    ) {
      errors.push(entry.slug + ": unexpected or duplicate direct tool " + id);
      continue;
    }
    names.add(def.name);
    if (owner.slug === root.slug) continue;
    allowed.add(id);
    (map[owner.slug] ??= []).push(def.name);
  }
  for (const id of expected)
    errors.push(entry.slug + ": missing direct tool " + id);
  return {
    errors,
    access: { allowed, map, notice: "" },
    tools: direct.map(({ def }) => def),
  };
}

export function lintAllPrompts(options: {
  meta: PromptMeta;
  catalogTools: PromptTool[];
  hub?: { instructions: string; tools: PromptTool[] };
  services?: readonly string[];
  warnings?: string[] | undefined;
}): string[] {
  const hub = options.hub ?? getHubPromptSnapshot();
  const targetServices = options.services ?? PROMPT_HYGIENE_SERVICES;
  const errors: string[] = [];

  scan(options.meta, "meta", errors);
  scan(options.catalogTools, "catalog", errors);
  scan(hub, "hub", errors);
  if (errors.length) return errors;
  errors.push(
    ...lintPromptGroup({
      scope: "hub",
      instructions: hub.instructions,
      tools: hub.tools,
      limits: PROMPT_LIMITS.hub,
      mounted: scope().map,
      warnings: options.warnings,
    }),
  );

  const projections = new Map<string, ReturnType<typeof serviceProjection>>();
  for (const entry of catalog) {
    const { slug } = entry;
    const direct = serviceProjection(entry);
    projections.set(slug, direct);
    errors.push(...direct.errors);
    if (direct.errors.length) continue;
    const { access } = direct;
    const projection = scopedTools(access);
    const previousErrors = errors.length;
    scan(projection, "hub:" + slug, errors);
    if (errors.length > previousErrors) return errors;
    errors.push(
      ...lintPromptGroup({
        scope: "hub:" + slug,
        warnings: options.warnings,
        instructions: hub.instructions,
        tools: projection.tools as unknown as PromptTool[],
        mounted: access.map,
        limits: PROMPT_LIMITS.hub,
      }),
    );
  }

  for (const tool of [
    ...options.catalogTools,
    ...hub.tools.map((t) => ({ ...t, service: "hub" })),
  ]) {
    const label = tool.service + "." + tool.name;
    const input = signature(tool.inputSchema ?? {});
    let output = signature(tool.outputSchema ?? {}, label);
    // The hub carries arbitrary JSON results and opaque schema documents.
    if (label === "hub.run_code")
      output = output.replace(/^{value:unknown(?=[,}])/, "{value:JSON");
    if (label === "hub.search_tools")
      output = output.replace(
        /\b(inputSchema|outputSchema)\?:\{\}/g,
        "$1?:Schema",
      );
    if (/(?<!")\bunknown\b(?!")/.test(input + output))
      errors.push(label + ": signature-unknown");
    const emptyArgs =
      input === "{}" && tool.inputSchema?.additionalProperties === false;
    if ((!emptyArgs && input.includes("{}")) || output.includes("{}"))
      errors.push(label + ": signature-empty-object");
  }

  for (const slug of targetServices) {
    const service = services.find((s) => s.slug === slug);
    const direct = projections.get(slug);
    const check = (
      instructions: string,
      tools: PromptTool[],
      companions: PromptTool[],
    ) => {
      const chinese = (label: string, value?: string) => {
        if (value && !/\p{Script=Han}/u.test(value))
          errors.push(label + ": expected-chinese");
      };
      chinese(slug + ".instructions", instructions);
      for (const t of [...tools, ...companions])
        chinese(slug + "." + t.name, t.description);
      errors.push(
        ...lintPromptGroup({
          scope: slug,
          account:
            service && "account" in service ? service.account : undefined,
          instructions,
          tools,
          companions,
          limits: PROMPT_LIMITS.service,
          warnings: options.warnings,
        }),
      );
    };
    check(
      options.meta[slug]?.instructions ?? "",
      options.catalogTools.filter((t) => t.service === slug),
      (direct?.tools.filter((t) => t.service !== slug) ?? []) as PromptTool[],
    );
    const entry = catalog.find((e) => e.slug === slug);
    if (entry && direct && !direct.errors.length) {
      const wire = promptSnapshot(entry);
      scan(wire, "direct:" + slug, errors);
      const owners = new Map(direct.tools.map((t) => [t.name, t.service]));
      const listed: PromptTool[] = [];
      for (const tool of wire.tools) {
        const owner = owners.get(tool.name);
        if (!owner) {
          errors.push(
            slug + ": unexpected or duplicate wire tool " + tool.name,
          );
          continue;
        }
        owners.delete(tool.name);
        listed.push({ ...tool, service: owner });
      }
      for (const name of owners.keys())
        errors.push(slug + ": missing wire tool " + name);
      check(
        wire.instructions,
        listed.filter((t) => t.service === slug),
        listed.filter((t) => t.service !== slug),
      );
    }
  }

  return [...new Set(errors)];
}

if (import.meta.main) {
  const { run } = await import("./review-inputs");
  await run(
    process.argv.includes("--staged")
      ? { kind: "index" }
      : { kind: "worktree" },
    "copy",
    true,
  );
}
