import { jsonBytes } from "../../shared/search-budget";
import type index from "../../catalog/tools.json";
import type { External } from "../mcp/runtime";

export type DiscoveryTool = (typeof index)[number] | External["tools"][number];
type Schema = Record<string, unknown>;
const record = (x: unknown): x is Schema =>
  !!x && typeof x === "object" && !Array.isArray(x);
const identifier = /^[a-zA-Z_$][\w$]*$/;
const key = (s: string) => (identifier.test(s) ? s : JSON.stringify(s));
const clip = (s: string, n: number) =>
  s.length <= n ? s : [...s].slice(0, n).join("") + "…";
const comment = (s: string) => "/*" + s.replaceAll("*/", "*\\/") + "*/";

// Only the generated catalog has redundant Zod bounds. Never walk literal data as schemas.
function cleanSchema(node: unknown): unknown {
  if (!record(node)) return node;
  const { $schema, ...out } = node;
  if (out.type === "integer") {
    if (out.minimum === Number.MIN_SAFE_INTEGER) delete out.minimum;
    if (out.maximum === Number.MAX_SAFE_INTEGER) delete out.maximum;
  }
  if (record(out.properties))
    out.properties = Object.fromEntries(
      Object.entries(out.properties).map(([k, v]) => [k, cleanSchema(v)]),
    );
  if (out.items) out.items = cleanSchema(out.items);
  for (const k of ["anyOf", "oneOf", "allOf", "prefixItems"])
    if (Array.isArray(out[k])) out[k] = out[k].map(cleanSchema);
  return out;
}

type Expr = string | Expr[] | Shape;
type Shape = { fields: Map<string, Expr>; bases: string[]; enum?: string };
function render(expr: Expr, live?: Set<Shape>): string {
  if (typeof expr === "string") return expr;
  if (Array.isArray(expr)) return expr.map((x) => render(x, live)).join("");
  live?.add(expr);
  if (expr.enum) return expr.enum;
  const parts = [...expr.bases];
  if (expr.fields.size || !parts.length)
    parts.push(
      "{" +
        [...expr.fields].map(([k, v]) => k + ":" + render(v, live)).join(",") +
        "}",
    );
  return parts.join("&");
}
const shape = (): Shape => ({ fields: new Map(), bases: [] });
const join = (parts: Expr[], separator: string): Expr =>
  parts.map((p, i) => [i ? separator : "", p]);

// Fold actual nodes, never substrings inside descriptions, keys or literal values.
function foldPageTypes(roots: Expr[], defs: Expr[]) {
  const live = new Set<Shape>();
  function refresh() {
    live.clear();
    for (const expr of [...roots, ...defs]) render(expr, live);
  }
  const name = () => "T" + (defs.length + 1);
  function extract(base: Shape, targets: Shape[]) {
    if (targets.length < 2) return;
    const alias = name();
    const text = render(base);
    // A new property costs a comma. Only the first definition adds the wrapper.
    const entry = { [alias]: text };
    let saved = 1 - jsonBytes(defs.length ? entry : { shared_types: entry });
    const changes = targets.map((target) => {
      const rest = new Map(target.fields);
      for (const k of base.fields.keys()) rest.delete(k);
      const next = { fields: rest, bases: [...target.bases, alias] };
      saved += jsonBytes(render(target)) - jsonBytes(render(next));
      return next;
    });
    if (saved < 24) return;
    targets.forEach((target, i) => {
      delete target.enum;
      Object.assign(target, changes[i]);
    });
    defs.push(base);
  }
  // Collect common envelopes before factoring their small children.
  const top = roots.filter(
    (r): r is Shape => typeof r === "object" && !Array.isArray(r) && !r.enum,
  );
  const occurrences = new Map<string, { field: string; rows: number[] }>();
  top.forEach((row, i) => {
    for (const [field, expr] of row.fields) {
      const id = field + ":" + render(expr);
      const group = occurrences.get(id) ?? { field, rows: [] };
      group.rows.push(i);
      occurrences.set(id, group);
    }
  });
  const groups = new Map<string, { fields: string[]; rows: number[] }>();
  for (const { field, rows } of occurrences.values()) {
    if (rows.length < 2) continue;
    const id = rows.join();
    const group = groups.get(id) ?? { fields: [], rows };
    group.fields.push(field);
    groups.set(id, group);
  }
  for (const { fields, rows } of groups.values()) {
    const targets = rows.map((i) => top[i]!);
    const base = shape();
    for (const k of fields) base.fields.set(k, targets[0]!.fields.get(k)!);
    if (fields.length > 1 || jsonBytes(render(base)) >= 50)
      extract(base, targets);
  }
  refresh();
  const candidates = new Map<string, Shape[]>();
  const byKey = new Map<string, Shape[]>();
  const excluded = new Set([...top, ...defs]);
  for (const node of live) {
    if (excluded.has(node) || (node.fields.size < 3 && !node.enum)) continue;
    const id = render(node);
    const group = candidates.get(id) ?? [];
    group.push(node);
    candidates.set(id, group);
    for (const k of node.fields.keys()) {
      const rows = byKey.get(k) ?? [];
      rows.push(node);
      byKey.set(k, rows);
    }
  }
  // Parents first. Once a parent is shared its children count only once.
  const ordered = [...candidates]
    .map(([s, nodes]) => ({ nodes, size: jsonBytes(s) }))
    .sort(
      (a, b) =>
        Number(!!a.nodes[0]!.enum) - Number(!!b.nodes[0]!.enum) ||
        b.size - a.size,
    );
  const available = (node: Shape) => live.has(node) && !node.bases.length;
  for (const { nodes } of ordered) {
    const node = nodes.find(available);
    if (!node) continue;
    const fields = [...node.fields].map(([k, v]) => [k, render(v)] as const);
    // A superset must contain even the least frequent key.
    const pool =
      fields
        .map(([k]) => byKey.get(k)!)
        .sort((a, b) => a.length - b.length)[0] ?? nodes;
    const matches = pool.filter(
      (other) =>
        available(other) &&
        other.fields.size >= fields.length &&
        fields.every(
          ([k, v]) => other.fields.has(k) && render(other.fields.get(k)!) === v,
        ),
    );
    if (matches.length < 2) continue;
    const before = defs.length;
    extract({ ...node }, matches);
    if (defs.length !== before) refresh();
  }
}

export type Stage = "S0" | "S1" | "S2a" | "S2b" | "S3";
const notices = {
  S1: "输入约束已转为紧凑类型，注释保留参数说明。",
  S2a: "长说明、枚举和深层类型可能截断，已省略返回字段说明。",
  S2b: "仅展示调用结构，已省略字段说明和约束，枚举和深层类型可能截断。",
  S3: "仅展示部分顶层字段和浅层类型，优先列出必填参数。写入前请查详情确认分支条件。",
};
const limits = {
  S0: { depth: 96, choices: Infinity },
  S1: { depth: 96, choices: Infinity },
  S2a: { depth: 6, choices: 16 },
  S2b: { depth: 4, choices: 12 },
  S3: { depth: 2, choices: 8 },
};
type Options = {
  stage: Stage;
  mode: "compact" | "input" | "output";
  defs?: Expr[];
  width?: number;
  external?: boolean;
};
function schemaType(
  root: unknown,
  { mode, stage, defs, width = 80, external }: Options,
): Expr {
  const detail = mode !== "compact";
  const docs =
    detail &&
    stage !== "S2b" &&
    stage !== "S3" &&
    !(stage === "S2a" && mode === "output");
  const { depth, choices } = limits[stage];
  const limit = stage === "S2b" && !detail ? 8 : choices;
  const refs = new Map<string, string>();
  let needsDefinitions = false;
  function visit(raw: unknown, left: number): Expr {
    if (left < 0)
      return stage === "S0" || stage === "S1"
        ? "unknown" + comment(JSON.stringify(raw ?? {}))
        : "unknown";
    if (stage === "S3" && (width === 0 || left === 0)) {
      const type = record(raw) ? raw.type : undefined;
      return typeof type === "string" &&
        [
          "object",
          "array",
          "integer",
          "string",
          "number",
          "boolean",
          "null",
        ].includes(type)
        ? type
        : "unknown";
    }
    if (!record(raw)) return raw === false ? "never" : "unknown";
    const {
      description,
      $ref,
      $defs,
      definitions,
      $schema,
      properties,
      required,
      items,
      prefixItems,
      anyOf,
      oneOf,
      allOf,
      type,
      enum: values,
      const: literal,
      additionalProperties,
      ...constraints
    } = raw;
    const child = (x: unknown) => visit(x, left - 1);
    const parts: Expr[] = [];
    if (typeof $ref === "string") {
      let target: unknown = root;
      for (const token of $ref.slice(2).split("/")) {
        const k = token.replaceAll("~1", "/").replaceAll("~0", "~");
        target =
          record(target) && Object.hasOwn(target, k) ? target[k] : undefined;
      }
      if (!$ref.startsWith("#/") || target === undefined)
        parts.push("unknown" + comment($ref));
      else if (refs.has($ref)) parts.push(refs.get($ref)!);
      else if (defs) {
        const i = defs.length,
          alias = "T" + (i + 1);
        refs.set($ref, alias);
        defs.push("unknown");
        defs[i] = child(target);
        parts.push(alias);
      } else {
        refs.set($ref, "unknown");
        parts.push(child(target));
        refs.delete($ref);
      }
    }
    if (
      stage === "S3" &&
      left < depth &&
      (literal !== undefined || Array.isArray(values))
    ) {
      const choices = Array.isArray(values) ? values : [literal];
      return (
        [
          ...new Set(
            choices.map((x) =>
              x === null ? "null" : Array.isArray(x) ? "array" : typeof x,
            ),
          ),
        ].join("|") || "never"
      );
    }
    if (literal !== undefined) parts.push(JSON.stringify(literal));
    if (Array.isArray(values)) {
      const text =
        values
          .slice(0, limit)
          .map((x) => JSON.stringify(x))
          .join("|") +
        (values.length > limit ? comment("+" + (values.length - limit)) : "");
      parts.push(
        values.length >= 4 && jsonBytes(text) >= 82
          ? { ...shape(), enum: text }
          : text || "never",
      );
    }
    const mandatory = new Set(Array.isArray(required) ? required : []);
    // Only allOf applies every branch to this same instance. Keep any
    // constraints that cannot be expressed by marking the parent's fields.
    function absorbed(branch: unknown): boolean {
      if (!record(branch)) return false;
      const names = Array.isArray(branch.required) ? branch.required : [];
      for (const name of names) mandatory.add(name);
      const nested = Array.isArray(branch.allOf)
        ? branch.allOf.map(absorbed)
        : [];
      return (
        (names.length > 0 || nested.length > 0) &&
        Object.keys(branch).every((k) => k === "required" || k === "allOf") &&
        names.every(
          (k) => record(properties) && Object.hasOwn(properties, k),
        ) &&
        nested.every(Boolean)
      );
    }
    const conjuncts =
      Array.isArray(allOf) &&
      record(properties) &&
      literal === undefined &&
      !Array.isArray(values)
        ? allOf.filter((branch) => !absorbed(branch))
        : allOf;
    for (const branches of [anyOf, oneOf, conjuncts])
      if (Array.isArray(branches) && branches.length) {
        const types = branches.map((branch) => {
          const value = child(branch);
          return branches === conjuncts &&
            record(branch) &&
            (branch.anyOf ||
              branch.oneOf ||
              branch.enum ||
              Array.isArray(branch.type))
            ? ["(", value, ")"]
            : value;
        });
        parts.push(
          branches === oneOf && docs
            ? ["oneOf<", join(types, ","), ">"]
            : join(types, branches === conjuncts ? "&" : "|"),
        );
      }
    function typed(t: unknown): Expr {
      if (t === "object") {
        const obj = shape();
        let entries = Object.entries(record(properties) ? properties : {});
        const count = entries.length;
        if (stage === "S3")
          entries = entries
            .sort(
              ([a], [b]) => Number(mandatory.has(b)) - Number(mandatory.has(a)),
            )
            .slice(0, width);
        for (const [k, v] of entries)
          obj.fields.set(key(k) + (mandatory.has(k) ? "" : "?"), child(v));
        if (count > entries.length)
          return [obj, comment("+" + (count - entries.length))];
        if (!count && additionalProperties)
          return ["Record<string,", child(additionalProperties), ">"];
        return obj;
      }
      if (t === "array") {
        if (Array.isArray(prefixItems))
          return [
            "[",
            join(prefixItems.map(child), ","),
            items === false ? "" : [",...Array<", child(items), ">"],
            "]",
          ];
        return ["Array<", child(items), ">"];
      }
      if (t === "integer") return detail ? "int" : "number";
      return typeof t === "string" &&
        ["boolean", "number", "string", "null"].includes(t)
        ? t
        : "unknown";
    }
    if (literal === undefined && !Array.isArray(values)) {
      if (Array.isArray(type))
        parts.push(join([...new Set(type)].map(typed), "|"));
      else if (type || properties || prefixItems || items)
        parts.push(typed(type ?? (properties ? "object" : "array")));
    }
    const body =
      parts.length === 0
        ? "unknown"
        : parts.length === 1
          ? parts[0]!
          : join(
              parts.map((x) => ["(", x, ")"]),
              "&",
            );
    if (!docs) return body;
    if (external && additionalProperties !== undefined)
      constraints.additionalProperties = additionalProperties;
    if (
      external &&
      Array.isArray(required) &&
      required.some((k) => !record(properties) || !Object.hasOwn(properties, k))
    )
      constraints.required = required;
    if (external && (literal !== undefined || Array.isArray(values))) {
      if (type) constraints.type = type;
      if (properties) Object.assign(constraints, { properties, required });
      if (items !== undefined || prefixItems)
        Object.assign(constraints, { items, prefixItems });
    }
    const extra = Object.keys(constraints).length
      ? JSON.stringify(constraints)
      : "";
    if (external && extra.includes('"$ref"')) needsDefinitions = true;
    const extras = extra ? comment(extra) : "";
    const note =
      typeof description === "string"
        ? comment(stage === "S2a" ? clip(description, 60) : description)
        : "";
    return extras || note ? [body, extras, note] : body;
  }
  const result = visit(root, depth);
  // Keep local pointers inside opaque conditional constraints resolvable.
  if (needsDefinitions && record(root) && (root.$defs || root.definitions))
    return [
      result,
      comment(
        JSON.stringify({ $defs: root.$defs, definitions: root.definitions }),
      ),
    ];
  return result;
}

export function signature(schema: unknown, _path = "") {
  return render(schemaType(schema, { mode: "compact", stage: "S0" }));
}

const distinctions: Record<string, string> = {
  "netease-music.recognize_track": "向网易云发送音频或指纹，不支持纯旋律哼唱",
  "netease-music.manage_playlist": "创建默认私密，公开和删除须确认",
  "netease-music.update_library": "关注或更换公开头像须确认",
  "netease-music.manage_cloud": "上传或删除云盘歌曲须确认",
  "netease-music.update_playlist_tracks":
    "增删、排序或撤回，批量移除须核对范围",
  "netease-music.search_music": "按关键词找歌，取单首歌词用 get_track",
  "netease-music.get_track": "详情传 track_ids，歌词传 track_id",
  "files.create_link": "签发公网短链，持链者可下载",
  "files.fetch_file": "从公网地址下载到私有文件库",
  "tomato-novel.post_community": "评论或回复会对外发布",
};
const hints = [
  "readOnlyHint",
  "destructiveHint",
  "idempotentHint",
  "openWorldHint",
] as const;
function callPath(service: string, tool: string) {
  return (
    "hub" +
    [service, tool]
      .map((s) => {
        const name = s.replaceAll("-", "_");
        return identifier.test(name)
          ? "." + name
          : "[" + JSON.stringify(name) + "]";
      })
      .join("")
  );
}
export function renderTools(
  tools: DiscoveryTool[],
  detail: boolean,
  external: ReadonlyMap<string, string>,
  stage: Stage = "S0",
  width = 80,
) {
  const defs: Expr[] = [],
    roots: Expr[] = [];
  const rows = tools.map((t) => {
    const upstream = external.has(t.service);
    const options = { stage, defs, width, external: upstream };
    const input =
      detail && stage === "S0"
        ? undefined
        : schemaType(t.inputSchema, {
            ...options,
            mode: detail ? "input" : "compact",
          });
    const output =
      detail && t.outputSchema
        ? schemaType(
            upstream || !detail ? t.outputSchema : cleanSchema(t.outputSchema),
            { ...options, mode: detail ? "output" : "compact" },
          )
        : undefined;
    if (input) roots.push(input);
    if (output) roots.push(output);
    return { t, input, output };
  });
  foldPageTypes(roots, defs);
  const items: Array<{
    id: string;
    title: string;
    signature?: string;
    call?: string;
    name?: string;
    service?: string;
    description?: string;
    inputSchema?: unknown;
    input?: string;
    output?: string;
    annotations?: Record<string, boolean>;
  }> = rows.map(({ t, input, output }) => {
    const { id, name, service } = t;
    const call = callPath(service, name);
    const title =
      stage === "S0" || stage === "S1" ? t.title : clip(t.title, 128);
    if (!detail)
      return {
        id,
        title,
        description: [
          t.annotations?.readOnlyHint
            ? "只读"
            : t.annotations?.destructiveHint
              ? "写入，可能覆盖或删除"
              : "写入",
          distinctions[id] ?? clip(t.description.split(/[。；]/)[0] ?? "", 48),
        ]
          .filter(Boolean)
          .join(" · "),
        signature: call + "(args:" + render(input!) + ")",
      };
    const description =
      stage === "S0" || stage === "S1"
        ? t.description
        : clip(t.description, stage === "S2a" ? 500 : 120);
    const annotations = Object.fromEntries(
      hints
        .filter((k) => typeof t.annotations?.[k] === "boolean")
        .map((k) => [k, t.annotations[k]]),
    );
    return {
      id,
      title,
      call,
      service,
      name,
      description,
      annotations,
      ...(input
        ? { input: render(input) }
        : {
            inputSchema: external.has(service)
              ? t.inputSchema
              : cleanSchema(t.inputSchema),
          }),
      ...(output ? { output: render(output) } : {}),
    };
  });
  return {
    items,
    ...(defs.length
      ? {
          shared_types: Object.fromEntries(
            defs.map((expr, i) => ["T" + (i + 1), render(expr)]),
          ),
        }
      : {}),
    ...(stage === "S0" ? {} : { notice: notices[stage] }),
  };
}

export function fitExternal<T>(
  detail: boolean,
  page: (stage: Stage, width?: number) => T,
  fits: (page: T) => boolean,
) {
  const stages: Stage[] = detail ? ["S1", "S2a", "S2b"] : ["S2a", "S2b"];
  for (const stage of stages) {
    const result = page(stage);
    if (fits(result)) return result;
  }
  for (let width = 80; ; width = Math.floor(width / 2)) {
    const result = page("S3", width);
    if (fits(result)) return result;
    if (!width) return undefined;
  }
}
