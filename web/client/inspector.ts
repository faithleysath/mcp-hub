type Schema = {
  type?: string | string[];
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
  anyOf?: Schema[];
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
type Contract = {
  name: string;
  description: string;
  annotations: Record<string, boolean>;
  inputSchema: Schema;
  outputSchema: Schema;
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
const code = (value: unknown, cls = "") => el("code", cls, String(value));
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
  const s = choices?.length === 1 ? { ...input, ...choices[0] } : input;
  const types = [s.type].flat();
  return {
    s,
    nullable:
      types.includes("null") || input.anyOf?.some((v) => v.type === "null"),
    type: types.filter((t) => t !== "null").join(" | ") || "object",
    variants: choices && choices.length > 1 ? choices : null,
  };
}
function typeOf(s: Schema): string {
  const { type } = unpack(s);
  return type === "array" ? typeOf(s.items ?? {}) + "[]" : type;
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
  if (s.description) notes.append(doc(s.description));
  if (s.enum) {
    const chips = span("choices");
    for (const v of s.enum) {
      const chip = span("choice", code(v));
      if (v === s.default) {
        chip.classList.add("preset");
        chip.title = "默认";
      }
      chips.append(chip);
    }
    notes.append(chips);
  }
  function constraints(o: Schema, prefix = "") {
    const facts = span("facts");
    const fact = (label: string, value: unknown) =>
      facts.append(span("fact", prefix + label, code(value)));
    if ("default" in o && !o.enum)
      fact(
        "默认",
        typeof o.default === "object" ? JSON.stringify(o.default) : o.default,
      );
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
  if (s.items && s.items.type !== "object") {
    if (s.items.description) notes.append(doc(s.items.description));
    constraints(s.items, "单项");
  }
  return notes;
}
function properties(schema: Schema, output: boolean) {
  const list = el("div", "fields");
  for (const [key, item] of Object.entries(schema.properties ?? {})) {
    list.append(field(key, item, !!schema.required?.includes(key), output));
  }
  return list;
}
function field(
  key: string,
  schema: Schema,
  required: boolean,
  output: boolean,
  variant = false,
): HTMLElement {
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
  const row = el(count ? "summary" : "div", "field-line", head);
  if (notes.childNodes.length) row.append(notes);
  if (!count) return el("div", "field", row);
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
        variants.forEach((item, i) => {
          const tag = item.properties?.type;
          const name =
            tag?.const ?? tag?.enum?.join(" / ") ?? "结构 " + (i + 1);
          children.append(field(name, item, true, output, true));
        });
      } else children.append(properties(structure, output));
      node.append(children);
    },
    { once: true },
  );
  return node;
}
function outputPanel(schema: Schema) {
  const panel = el("div", "output");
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
  const groups: [
    Record<string, Schema>,
    Record<string, Schema>,
    Record<string, Schema>,
  ] = [{}, {}, {}];
  for (const [name, item] of Object.entries(schema.properties ?? {})) {
    const group = page.includes(name) ? 1 : source.includes(name) ? 2 : 0;
    groups[group][name] = item;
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
      idx === 1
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
    section.dataset.group = idx === 1 ? "page" : "freshness";
    panel.append(section);
  }
  return panel;
}
function jsonView(data: unknown) {
  const pre = el("pre", "json");
  pre.tabIndex = 0;
  const tokens = JSON.stringify(data, null, 2).split(/("(?:[^"\\]|\\.)*")/g);
  tokens.forEach((token, i) => {
    pre.append(
      i % 2
        ? span(tokens[i + 1]?.startsWith(":") ? "key" : "literal", token)
        : token,
    );
  });
  return pre;
}
function rawPanel(t: Contract, briefText?: string) {
  const raw = el("div", "original");
  const heading = (zh: string, id: string) => el("h3", "", zh, code(id));
  const prose = el("p", "", t.description);
  prose.lang = /\p{Script=Han}/u.test(t.description) ? "zh-CN" : "en";
  const attrs = el("dl", "annotations");
  const labels: Record<string, string[]> = {
    readOnlyHint: ["只读", "可写入"],
    destructiveHint: ["可能破坏数据", "无破坏性"],
    idempotentHint: ["幂等", "非幂等"],
    openWorldHint: ["开放环境", "封闭环境"],
  };
  for (const [key, v] of Object.entries(t.annotations)) {
    attrs.append(
      el(
        "div",
        "",
        el("dt", "", code(key)),
        el("dd", "", code(v), span("", labels[key]?.[v ? 0 : 1] ?? String(v))),
      ),
    );
  }
  if (briefText !== t.description)
    raw.append(heading("工具说明", "description"), prose);
  raw.append(heading("行为注解", "annotations"), attrs);
  for (const k of ["inputSchema", "outputSchema"] as const) {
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
  tabs.setAttribute("aria-label", row.querySelector(".zh")!.textContent!);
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
  const input = properties(t.inputSchema, false);
  if (!input.children.length) input.append(el("p", "zero", "无需输入参数"));
  const configs: [string, HTMLElement, Schema?][] = [
    ["输入参数", input, t.inputSchema],
    ["返回结构", outputPanel(t.outputSchema), t.outputSchema],
    [
      "原始契约",
      rawPanel(t, content.querySelector(".brief")?.textContent ?? undefined),
    ],
  ];
  configs.forEach(([label, view, schema], i) => {
    const button = el("button", "", label);
    if (schema)
      button.append(
        span("total", String(Object.keys(schema.properties ?? {}).length)),
      );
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

export function inspector(root: HTMLElement) {
  for (const note of document.querySelectorAll<HTMLDetailsElement>(
    ".notes details",
  )) {
    note.addEventListener("toggle", () => {
      if (!note.open) return;
      const box = note.getBoundingClientRect();
      const shift = Math.min(box.top - 16, box.bottom - innerHeight + 22);
      if (shift > 0) scrollBy(0, shift);
    });
  }
  let contracts: Promise<Contract[]> | undefined;
  for (const row of root.querySelectorAll<HTMLDetailsElement>(".tool")) {
    const summary = row.querySelector("summary")!;
    summary.addEventListener("click", async (e) => {
      e.preventDefault();
      if (row.open) {
        row.open = false;
        return;
      }
      const before = row.getBoundingClientRect().top;
      const last = root.querySelector<HTMLDetailsElement>(".tool[open]");
      if (last) last.open = false;
      row.open = true;
      const y = row.getBoundingClientRect().top;
      if (y < 0 || Math.max(before, y) > innerHeight * 0.28)
        row.scrollIntoView({ block: "start" });
      if (row.querySelector(".tabs,.loading-contract")) return;
      const state = el("p", "loading-contract", "正在读取契约…");
      row.querySelector(".params")!.append(state);
      try {
        contracts ??= fetch(root.dataset.contracts!, {
          signal: AbortSignal.timeout(8000),
        }).then((r) => {
          if (!r.ok) throw Error();
          return r.json();
        });
        const tool = (await contracts).find((t) => t.name === row.id);
        if (!tool) throw Error();
        inspect(tool, row);
        state.remove();
      } catch {
        contracts = undefined;
        state.textContent = "契约读取失败，请重新展开重试。";
        row.addEventListener("toggle", () => state.remove(), { once: true });
      }
    });
  }
  if (location.hash === "#instructions")
    document.querySelector<HTMLDetailsElement>("#instructions")!.open = true;
  const target = document.getElementById(location.hash.slice(1));
  if (target?.matches(".tool")) target.querySelector("summary")!.click();
}
