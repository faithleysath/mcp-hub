const maxDepth = 6,
  maxProperties = 100;
type Schema = {
  type?: string | string[];
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
  anyOf?: Schema[];
  allOf?: Schema[];
  oneOf?: Schema[];
  additionalProperties?: boolean | Schema;
  description?: string;
  enum?: unknown[];
  default?: unknown;
  const?: string;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  pattern?: string;
  format?: string;
};
export type Contract = {
  name: string;
  title?: string;
  description?: string;
  annotations?: Partial<
    Record<
      "readOnlyHint" | "destructiveHint" | "idempotentHint" | "openWorldHint",
      boolean
    >
  >;
  inputSchema: Schema;
  outputSchema?: Schema;
};
type Child = Node | string;
const el = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls = "",
  ...children: Child[]
) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  n.append(...children);
  return n;
};
const span = (cls: string, ...text: Child[]) => el("span", cls, ...text);
const code = (value: unknown, cls = "") =>
  el(
    "code",
    cls,
    typeof value === "object" ? JSON.stringify(value) : String(value),
  );
function arrow() {
  const n = 15;
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  for (const [k, v] of Object.entries({
    width: n,
    height: n,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": "1.8",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "aria-hidden": "true",
  }))
    svg.setAttribute(k, String(v));
  const path = document.createElementNS(svg.namespaceURI, "path");
  path.setAttribute("d", "M9 5l7 7-7 7");
  svg.append(path);
  return svg;
}
function fold(label: Child, ...nodes: Child[]) {
  return el("details", "fold", el("summary", "", arrow(), label), ...nodes);
}
function unpack(input: Schema) {
  const choices = input.anyOf?.filter((s) => s.type !== "null");
  const variants = choices && choices.length > 1 ? choices : null;
  const s = choices?.length === 1 ? { ...input, ...choices[0] } : input;
  const types = [s.type].flat();
  const type =
    types.filter((t) => t !== "null").join(" | ") ||
    (s.type === "null"
      ? "null"
      : s.items
        ? "array"
        : s.properties ||
            s.required?.length ||
            s.additionalProperties ||
            variants ||
            s.allOf?.length ||
            s.oneOf?.length
          ? "object"
          : "任意值");
  return {
    s,
    nullable:
      types.includes("null") || input.anyOf?.some((v) => v.type === "null"),
    type,
    variants,
  };
}
function typeOf(s: Schema, depth = 0): string {
  const { type } = unpack(s);
  return type === "array" && depth < maxDepth
    ? typeOf(s.items ?? {}, depth + 1) + "[]"
    : type;
}
function spanRange(low?: number, high?: number, exclusive?: number) {
  if (exclusive != null)
    return "> " + exclusive + (high != null ? " 至 ≤ " + high : "");
  if (low == null) return "≤ " + high;
  if (high == null) return "≥ " + low;
  return low === high ? String(low) : low + "–" + high;
}
function notesFor(schema: Schema) {
  const { s } = unpack(schema);
  const notes = span("notes-cell");
  const doc = (text: string) => {
    const node = span("doc", text);
    node.lang = /\p{Script=Han}/u.test(text) ? "zh-CN" : "en";
    return node;
  };
  if (typeof s.description === "string") notes.append(doc(s.description));
  if (s.enum) {
    const chips = span("choices");
    batch(chips, s.enum, (v) => {
      const chip = span("choice", code(v));
      if (v === s.default) {
        chip.classList.add("preset");
        chip.title = "默认";
      }
      return chip;
    });
    notes.append(chips);
  }
  function constraints(o: Schema, prefix = "") {
    const facts = span("facts");
    const fact = (label: string, value: unknown) =>
      facts.append(span("fact", prefix + label, code(value)));
    if ("default" in o && !o.enum) fact("默认", o.default);
    if ("const" in o) fact("固定值", o.const);
    const min = o.minimum === Number.MIN_SAFE_INTEGER ? undefined : o.minimum;
    const max = o.maximum === Number.MAX_SAFE_INTEGER ? undefined : o.maximum;
    if (min != null || max != null || o.exclusiveMinimum != null)
      fact("范围", spanRange(min, max, o.exclusiveMinimum));
    if (o.minLength != null || o.maxLength != null)
      fact("长度", spanRange(o.minLength, o.maxLength) + " 字符");
    if (o.minItems != null || o.maxItems != null)
      fact("数量", spanRange(o.minItems, o.maxItems) + " 项");
    if (o.pattern) fact("正则", o.pattern);
    if (o.format) fact("格式", o.format);
    if (facts.childNodes.length) notes.append(facts);
  }
  constraints(s);
  if (s.items && typeof s.items === "object" && s.items.type !== "object") {
    if (typeof s.items.description === "string")
      notes.append(doc(s.items.description));
    constraints(s.items, "单项");
  }
  return notes;
}
function batch<T>(
  list: HTMLElement,
  items: T[],
  render: (item: T, i: number) => HTMLElement,
) {
  let offset = 0;
  const more = el("button", "plain");
  function next() {
    more.remove();
    items
      .slice(offset, offset + maxProperties)
      .forEach((item, i) => list.append(render(item, offset + i)));
    offset += maxProperties;
    if (offset < items.length) {
      more.textContent = "继续展开（剩余 " + (items.length - offset) + " 项）";
      list.append(more);
    }
  }
  more.addEventListener("click", next);
  next();
}
function properties(schema: Schema, output: boolean, depth = 0) {
  const list = el("div", "fields");
  const required = new Set(schema.required);
  batch(list, Object.entries(schema.properties ?? {}), ([key, item]) =>
    field(key, item, required.has(key), output, depth),
  );
  return list;
}
function field(
  key: string,
  schema: Schema,
  required: boolean,
  output: boolean,
  depth: number,
  variant = false,
): HTMLElement {
  if (typeof schema === "boolean")
    return el(
      "div",
      "field",
      code(key),
      schema ? " 允许任意值" : " 不允许取值",
    );
  const { s, nullable } = unpack(schema);
  const { s: structure, variants } = unpack(s.items ?? s);
  const count =
    variants?.length || Object.keys(structure.properties ?? {}).length;
  const title = span("field-name", code(key));
  const meta = span("meta", code(typeOf(s)));
  if (nullable) meta.append(span("nullable", "可空"));
  if (!variant && (!output || !required))
    meta.append(span(required ? "must" : "opt", required ? "必填" : "可选"));
  const head = span("identity", title, meta);
  const notes = notesFor(schema);
  const row = el(
    count && depth < maxDepth ? "summary" : "div",
    "field-line",
    head,
  );
  if (notes.childNodes.length) row.append(notes);
  if (!count) return el("div", "field", row);
  if (depth >= maxDepth) {
    row.append(span("branch", "层级过深，请查看原始契约"));
    return el("div", "field", row);
  }
  const toggle = span(
    "branch",
    count + (variants ? " 种结构" : " 个字段"),
    arrow(),
  );
  row.append(toggle);
  const node = el("details", "field", row);
  node.addEventListener(
    "toggle",
    () => {
      const children = el("div", "children");
      if (variants) {
        batch(children, variants, (item, i) => {
          const tag = item.properties?.type;
          const name =
            typeof tag?.const === "string"
              ? tag.const
              : tag?.enum?.filter((v) => typeof v === "string").join(" / ") ||
                "结构 " + (i + 1);
          return field(name, item, true, output, depth + 1, true);
        });
      } else children.append(properties(structure, output, depth + 1));
      node.append(children);
    },
    { once: true },
  );
  return node;
}
function allOfView(schema: Schema, output: boolean, depth = 0) {
  const list = el("div", "fields");
  const branches = schema.allOf ?? [];
  if (!branches.length) return list;
  if (depth === 0)
    list.append(el("p", "zero", "使用复合约束（allOf），详见原始契约。"));
  if (depth >= maxDepth) {
    list.append(el("p", "zero", "层级过深，请查看原始契约"));
    return list;
  }
  batch(list, branches, (branch, i) => {
    const label = "约束 " + (i + 1);
    if (
      branch == null ||
      (typeof branch !== "object" && typeof branch !== "boolean")
    )
      return el("div", "field", code(label), " 详见原始契约");
    if (typeof branch === "boolean")
      return field(label, branch, false, output, depth + 1, true);
    const propCount = Object.keys(branch.properties ?? {}).length;
    const hasNestedAllOf =
      Array.isArray(branch.allOf) && branch.allOf.length > 0;
    if (!propCount && !hasNestedAllOf)
      return field(label, branch, false, output, depth + 1, true);
    const node = fold(
      span(
        "group-name",
        label,
        ...(propCount ? [code(propCount + " 个字段")] : []),
      ),
    );
    node.addEventListener(
      "toggle",
      () => {
        const children = el("div", "children");
        if (propCount) children.append(properties(branch, output, depth + 1));
        if (hasNestedAllOf)
          children.append(allOfView(branch, output, depth + 1));
        node.append(children);
      },
      { once: true },
    );
    return node;
  });
  return list;
}
export function inputPanel(schema: Schema) {
  if (
    !Object.keys(schema.properties ?? {}).length &&
    Array.isArray(schema.allOf) &&
    schema.allOf.length
  )
    return allOfView(schema, false);
  const input = properties(schema, false);
  if (!input.children.length) input.append(el("p", "zero", "无需输入参数"));
  return input;
}
export function outputPanel(schema?: Schema) {
  const panel = el("div", "output");
  if (!schema)
    return el(
      "p",
      "zero",
      "未声明返回结构（outputSchema），请以实际调用结果为准。",
    );
  if (!Object.keys(schema.properties ?? {}).length) {
    if (Array.isArray(schema.allOf) && schema.allOf.length)
      return el("div", "output", allOfView(schema, true));
    return el("p", "zero", "未列出固定返回字段，详见原始契约。");
  }
  const page = [
    "offset",
    "limit",
    "returned",
    "has_more",
    "next_offset",
    "next_cursor",
    "truncated",
    "cursor",
  ];
  const source = [
    "freshness",
    "source",
    "lane",
    "stale",
    "degraded",
    "message",
  ];
  const groups: Record<string, Schema>[] = [
    Object.create(null),
    Object.create(null),
    Object.create(null),
    Object.create(null),
  ];
  for (const [name, item] of Object.entries(schema.properties ?? {})) {
    const group =
      name === "call_meta"
        ? 3
        : page.includes(name)
          ? 1
          : source.includes(name)
            ? 2
            : 0;
    groups[group]![name] = item;
  }
  for (const [idx, group] of groups.entries()) {
    const size = Object.keys(group).length;
    if (!size) continue;
    const rows = properties({ ...schema, properties: group }, true);
    if (!idx) {
      panel.append(rows);
      continue;
    }
    const hasSource = Object.keys(group).some(
      (k) => !["freshness"].includes(k),
    );
    const groupTitle =
      idx === 3
        ? "调用回执"
        : idx === 1
          ? size === 1 && group.truncated
            ? "截断状态"
            : "分页信息"
          : hasSource
            ? "新鲜度与来源"
            : "新鲜度";
    if (idx === 2) {
      const freshness = rows.children[Object.keys(group).indexOf("freshness")];
      if (freshness instanceof HTMLDetailsElement) freshness.open = true;
    }
    const section = fold(span("group-name", groupTitle, code(size)), rows);
    section.classList.add("group");
    section.dataset.group =
      idx === 3 ? "receipt" : idx === 1 ? "page" : "freshness";
    panel.append(section);
  }
  return panel;
}
function jsonView(data: unknown) {
  const pre = el("pre", "json");
  pre.tabIndex = 0;
  const json = JSON.stringify(data, null, 2);
  if (json.length > 32000) {
    pre.textContent = json;
    return pre;
  }
  const tokens = json.split(/("(?:[^"\\]|\\.)*")/g);
  tokens.forEach((token, i) => {
    pre.append(
      i % 2
        ? span(tokens[i + 1]?.startsWith(":") ? "key" : "literal", token)
        : token,
    );
  });
  return pre;
}
export function rawPanel(t: Contract, briefText?: string, external = false) {
  const raw = el("div", "original");
  const heading = (zh: string, id: string) => el("h3", "", zh, code(id));
  const prose = el("p", "", t.description ?? "");
  prose.lang = /\p{Script=Han}/u.test(t.description ?? "") ? "zh-CN" : "en";
  const attrs = el("dl", "annotations");
  const defaults = {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: true,
  };
  const labels = {
    readOnlyHint: ["只读", "可能写入"],
    destructiveHint: ["可能破坏数据", "无破坏性"],
    idempotentHint: ["重复调用效果相同", "重复调用可能有额外影响"],
    openWorldHint: ["可能访问外部系统", "仅限封闭环境"],
  };
  for (const key of Object.keys(defaults) as (keyof typeof defaults)[]) {
    const declared = t.annotations?.[key];
    const v = declared ?? defaults[key];
    const meaning = span("", labels[key][v ? 0 : 1]!);
    if (declared === undefined) meaning.append(el("small", "", "默认保守推断"));
    attrs.append(
      el("div", "", el("dt", "", code(key)), el("dd", "", code(v), meaning)),
    );
  }
  if (t.description && briefText !== t.description)
    raw.append(heading("工具说明", "description"), prose);
  raw.append(heading("行为注解", "annotations"), attrs);
  if (
    external &&
    Object.keys(defaults).every((key) =>
      Object.hasOwn(t.annotations ?? {}, key),
    )
  )
    raw.append(
      el(
        "small",
        "annotation-note",
        "网关会为未声明的注解填入默认保守推断值。快照未区分这些值与上游声明。",
      ),
    );
  for (const k of ["inputSchema", "outputSchema"] as const) {
    if (!t[k]) continue;
    const section = fold(
      span(
        "schema-name",
        k === "inputSchema" ? "输入结构" : "返回结构",
        code(k),
      ),
    );
    section.addEventListener("toggle", () => section.append(jsonView(t[k])), {
      once: true,
    });
    section.dataset.schema = k;
    raw.append(section);
  }
  return raw;
}
function inspect(t: Contract, row: HTMLDetailsElement) {
  const content = row.querySelector<HTMLElement>(".params")!;
  const tabs = el("div", "tabs");
  tabs.setAttribute("role", "tablist");
  tabs.setAttribute("aria-label", t.title || t.name);
  const panes: { button: HTMLButtonElement; panel: HTMLElement }[] = [];
  function select(i: number, focus = false) {
    const y = tabs.getBoundingClientRect().top;
    const anchored = focus && row.getBoundingClientRect().top < 0;
    panes.forEach(({ button, panel }, n) => {
      button.setAttribute("aria-selected", String(n === i));
      button.tabIndex = n === i ? 0 : -1;
      panel.hidden = n !== i;
    });
    if (focus) {
      if (y < 2 || anchored) row.scrollIntoView({ block: "start" });
      panes[i]?.button.focus({ preventScroll: true });
    }
  }
  const input = inputPanel(t.inputSchema);
  const configs: [string, HTMLElement, (Schema | undefined)?][] = [
    ["输入参数", input, t.inputSchema],
    ["返回结构", outputPanel(t.outputSchema), t.outputSchema],
    [
      "原始契约",
      rawPanel(
        t,
        content.querySelector(".brief")?.textContent ?? undefined,
        !!row.dataset.tool,
      ),
    ],
  ];
  configs.forEach(([label, view, schema], i) => {
    const button = el("button", "", label);
    if (schema) {
      const propCount = Object.keys(schema.properties ?? {}).length;
      if (propCount || !schema.allOf?.length)
        button.append(span("total", String(propCount)));
    }
    const panel = el("div", "pane", view);
    button.id = t.name + "-tab-" + i;
    panel.id = t.name + "-pane-" + i;
    button.setAttribute("role", "tab");
    button.setAttribute("aria-controls", panel.id);
    panel.setAttribute("role", "tabpanel");
    panel.setAttribute("aria-labelledby", button.id);
    panel.tabIndex = 0;
    button.addEventListener("click", () => select(i, true));
    button.addEventListener("keydown", (e) => {
      const keys: Record<string, number> = {
        ArrowRight: (i + 1) % 3,
        ArrowLeft: (i + 2) % 3,
        Home: 0,
        End: 2,
      };
      const target = keys[e.key];
      if (target != null) {
        e.preventDefault();
        select(target, true);
      }
    });
    tabs.append(button);
    panes.push({ button, panel });
  });
  content.append(tabs, ...panes.map((p) => p.panel));
  select(0);
}

export function inspector(root: HTMLElement, local: Contract[] = []) {
  for (const note of document.querySelectorAll<HTMLDetailsElement>(
    ".notes details",
  )) {
    note.ontoggle = () => {
      if (!note.open) return;
      const box = note.getBoundingClientRect();
      const shift = Math.min(box.top - 16, box.bottom - innerHeight + 22);
      if (shift > 0) scrollBy(0, shift);
    };
  }
  const assets = new Map<string, Promise<Contract[]>>();
  let scrollRequest = 0;
  async function openRow(row: HTMLDetailsElement, fromAnchor: boolean) {
    const token = ++scrollRequest;
    if (row.open && !fromAnchor) {
      row.open = false;
      return;
    }
    const before = row.getBoundingClientRect().top;
    const last = root.querySelector<HTMLDetailsElement>(".tool[open]");
    if (last && last !== row) last.open = false;
    row.open = true;
    const y = row.getBoundingClientRect().top;
    const shouldScroll =
      fromAnchor || y < 0 || Math.max(before, y) > innerHeight * 0.28;
    const scrollToRow = () => {
      if (token === scrollRequest && row.open)
        row.scrollIntoView({ block: "start" });
    };
    if (shouldScroll) scrollToRow();
    if (!row.querySelector(".tabs,.loading-contract")) {
      const state = el("p", "loading-contract", "正在读取契约…");
      row.querySelector(".params")!.append(state);
      const url =
        row.closest<HTMLElement>("[data-contracts]")?.dataset.contracts;
      try {
        if (url && !assets.has(url))
          assets.set(
            url,
            fetch(url, {
              signal: AbortSignal.timeout(8000),
            }).then((r) => {
              if (!r.ok) throw Error();
              return r.json();
            }),
          );
        const tools = url ? await assets.get(url)! : local;
        const tool = tools.find((t) => t.name === (row.dataset.tool ?? row.id));
        if (!tool) throw Error();
        inspect(tool, row);
        state.remove();
      } catch {
        if (url) assets.delete(url);
        state.textContent = "契约读取失败，请重新展开重试。";
        row.addEventListener("toggle", () => state.remove(), { once: true });
      }
    }
    if (shouldScroll) {
      scrollToRow();
      requestAnimationFrame(scrollToRow);
    }
  }
  for (const row of root.querySelectorAll<HTMLDetailsElement>(".tool")) {
    const summary = row.querySelector("summary")!;
    summary.addEventListener("click", (e) => {
      e.preventDefault();
      void openRow(row, false);
    });
  }
  function anchor(name = location.hash.slice(1)) {
    if (!name) return;
    const target = Array.from(
      root.querySelectorAll<HTMLDetailsElement>(".tool"),
    ).find((row) => (row.dataset.tool ?? row.id) === name);
    if (!target) {
      const note = document.querySelector<HTMLDetailsElement>("#instructions");
      if (name === "instructions" && note) note.open = true;
      return;
    }
    if (target.hidden)
      document.querySelector<HTMLButtonElement>(".clear-search")?.click();
    const group = target.closest<HTMLDetailsElement>(".companion");
    if (group) group.open = true;
    void openRow(target, true);
  }
  window.onhashchange = () => anchor();
  anchor();
  return anchor;
}
