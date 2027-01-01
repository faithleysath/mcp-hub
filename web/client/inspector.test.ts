import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { inputPanel, inspector, outputPanel, rawPanel } from "./inspector";

class ElementStub extends EventTarget {
  childNodes: (ElementStub | string)[] = [];
  dataset: Record<string, string> = {};
  attrs: Record<string, string> = {};
  className = "";
  open = false;
  hidden = false;
  tabIndex = 0;
  id = "";
  classList = { add: vi.fn() };
  scrollIntoView = vi.fn();
  focus = vi.fn();
  getBoundingClientRect = () => ({ top: 100 });
  constructor(readonly tag: string) {
    super();
  }
  get children(): ElementStub[] {
    return this.childNodes.filter(
      (c): c is ElementStub => typeof c !== "string",
    );
  }
  append(...children: (ElementStub | string)[]) {
    this.childNodes.push(...children);
  }
  remove() {}
  setAttribute(k: string, v: string) {
    this.attrs[k] = v;
  }
  get textContent(): string {
    return this.childNodes
      .map((c) => (typeof c === "string" ? c : c.textContent))
      .join("");
  }
  set textContent(value: string) {
    this.childNodes = [value];
  }
  querySelector(selector: string): ElementStub | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
  querySelectorAll(selector: string): ElementStub[] {
    const out: ElementStub[] = [];
    const match = (n: ElementStub) => {
      if (selector === ".tool") return n.className.split(" ").includes("tool");
      if (selector === ".tool[open]")
        return n.className.split(" ").includes("tool") && n.open;
      if (selector === ".params")
        return n.className.split(" ").includes("params");
      if (selector === ".brief")
        return n.className.split(" ").includes("brief");
      if (selector === ".tabs") return n.className.split(" ").includes("tabs");
      if (selector === ".tabs,.loading-contract")
        return (
          n.className.split(" ").includes("tabs") ||
          n.className.split(" ").includes("loading-contract")
        );
      return n.tag === selector;
    };
    const walk = (n: ElementStub) => {
      for (const c of n.children) {
        if (match(c)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  closest() {
    return null;
  }
  find(tag: string): ElementStub[] {
    return this.childNodes.flatMap((c) =>
      typeof c === "string"
        ? []
        : [...(c.tag === tag ? [c] : []), ...c.find(tag)],
    );
  }
}
beforeEach(() => {
  vi.stubGlobal("document", {
    createElement: (tag: string) => new ElementStub(tag),
    createElementNS: (_: string, tag: string) => new ElementStub(tag),
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});
it("renders missing outputs and distinguishes inferred annotations from declared values", () => {
  expect(outputPanel().textContent).toMatch(/未声明.*outputSchema/);
  const panel = rawPanel({
    name: "lookup",
    inputSchema: {},
    annotations: { readOnlyHint: true },
  }) as unknown as ElementStub;
  expect(panel.find("dd").map((e) => e.textContent)).toEqual([
    expect.stringMatching(/^true.*只读$/),
    expect.stringMatching(/^true.*默认保守推断/),
    expect.stringMatching(/^false.*默认保守推断/),
    expect.stringMatching(/^true.*默认保守推断/),
  ]);
});
it("renders untrusted keys and descriptions as text and expands wide schemas on demand", () => {
  const payload = "<img src=x onerror=alert(1)>";
  const properties = Object.fromEntries(
    Array.from({ length: 101 }, (_, i) => [
      i ? "key" + i : payload,
      { type: "string", description: payload },
    ]),
  );
  const panel = outputPanel({ properties }) as unknown as ElementStub;
  expect(panel.textContent).toContain(payload);
  expect(panel.find("img")).toHaveLength(0);
  expect(panel.textContent).not.toContain("key100");
  panel.find("button")[0]!.dispatchEvent(new Event("click"));
  expect(panel.textContent).toContain("key100");
});
it("limits expansion of deeply nested schema branches", () => {
  let schema: Parameters<typeof outputPanel>[0] = {
    type: "string",
    description: "deep leaf",
  };
  for (let i = 0; i < 40; i++)
    schema = { type: "object", properties: { child: schema } };
  const panel = outputPanel(schema) as unknown as ElementStub;
  for (let i = 0; i < 10; i++)
    panel.find("details").at(-1)?.dispatchEvent(new Event("toggle"));
  expect(panel.textContent).toContain("原始契约");
  expect(panel.textContent).not.toContain("deep leaf");
});
it("labels untyped fields without structural constraints as arbitrary values", () => {
  const panel = outputPanel({
    properties: {
      value: { description: "脚本返回结果" },
      maybeAny: { anyOf: [{ description: "可空任意值" }, { type: "null" }] },
      list: { type: "array", items: {} },
      structured: { properties: { nested: { type: "string" } } },
    },
  }) as unknown as ElementStub;
  const metaText = (name: string) =>
    [...panel.find("div"), ...panel.find("summary")].find(
      (d) => d.className === "field-line" && d.textContent.startsWith(name),
    )?.textContent ?? "";
  expect(metaText("value")).toContain("任意值");
  expect(metaText("value")).not.toContain("object");
  expect(metaText("maybeAny")).toContain("任意值");
  expect(metaText("maybeAny")).toContain("可空");
  expect(metaText("maybeAny")).not.toContain("object");
  expect(metaText("list")).toContain("任意值[]");
  expect(metaText("structured")).toContain("object");
});
it("displays root allOf guidance and enforces depth and batch limits", () => {
  const input = inputPanel({
    type: "object",
    allOf: [
      { properties: { id: { type: "string" } }, required: ["id"] },
      { properties: { mode: { type: "string" } } },
    ],
  }) as unknown as ElementStub;
  expect(input.textContent).not.toContain("无需输入参数");
  expect(input.textContent).toContain("allOf");
  expect(input.textContent).toContain("原始契约");
  input.find("details")[0]!.dispatchEvent(new Event("toggle"));
  expect(input.textContent).toContain("id");

  const output = outputPanel({
    type: "object",
    allOf: [{ properties: { status: { type: "string" } } }],
  }) as unknown as ElementStub;
  expect(output.textContent).not.toContain("未列出固定返回字段");
  expect(output.textContent).toContain("allOf");

  const wide = inputPanel({
    allOf: Array.from({ length: 101 }, (_, i) => ({
      description: "branch-" + i,
    })),
  }) as unknown as ElementStub;
  expect(wide.textContent).not.toContain("branch-100");
  wide.find("button")[0]!.dispatchEvent(new Event("click"));
  expect(wide.textContent).toContain("branch-100");

  let deep: Parameters<typeof outputPanel>[0] = {
    type: "string",
    description: "deep leaf",
  };
  for (let i = 0; i < 40; i++) deep = { allOf: [deep] };
  const nested = outputPanel(deep) as unknown as ElementStub;
  for (let i = 0; i < 10; i++)
    nested.find("details").at(-1)?.dispatchEvent(new Event("toggle"));
  expect(nested.textContent).toContain("原始契约");
  expect(nested.textContent).not.toContain("deep leaf");
});
it("re-scrolls the anchored tool after async contract load and ignores superseded anchors", async () => {
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    frames.push(cb);
    return frames.length;
  });
  vi.stubGlobal("innerHeight", 844);
  vi.stubGlobal("location", { hash: "" });
  vi.stubGlobal("window", { onhashchange: null });
  const resolvers = new Map<string, (res: Response) => void>();
  vi.stubGlobal(
    "fetch",
    vi.fn(
      (url: string) =>
        new Promise<Response>((resolve) => {
          resolvers.set(url, resolve);
        }),
    ),
  );
  const doc = {
    createElement: (tag: string) => new ElementStub(tag),
    createElementNS: (_: string, tag: string) => new ElementStub(tag),
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  vi.stubGlobal("document", doc);

  const root = new ElementStub("div");
  const makeTool = (name: string, url: string) => {
    const row = new ElementStub("details");
    row.className = "tool";
    row.id = name;
    row.dataset.contracts = url;
    row.closest = ((sel: string) =>
      sel === "[data-contracts]"
        ? row
        : sel === ".companion"
          ? companion
          : null) as ElementStub["closest"];
    const summary = new ElementStub("summary");
    const params = new ElementStub("div");
    params.className = "params";
    row.append(summary, params);
    return row;
  };
  const companion = new ElementStub("details");
  const first = makeTool("first_tool", "/first.json");
  const second = makeTool("second_tool", "/second.json");
  first.open = true;
  root.append(first, companion);
  companion.append(second);

  const anchor = inspector(root as unknown as HTMLElement);
  anchor("first_tool");
  anchor("second_tool");
  expect(companion.open).toBe(true);
  expect(first.open).toBe(false);
  expect(second.open).toBe(true);

  first.scrollIntoView.mockClear();
  second.scrollIntoView.mockClear();

  resolvers.get("/first.json")!(
    Response.json([{ name: "first_tool", inputSchema: {} }]),
  );
  await vi.waitFor(() =>
    expect(first.querySelectorAll(".tabs")).toHaveLength(1),
  );
  expect(first.scrollIntoView).not.toHaveBeenCalled();

  resolvers.get("/second.json")!(
    Response.json([{ name: "second_tool", inputSchema: {} }]),
  );
  await vi.waitFor(() =>
    expect(second.scrollIntoView).toHaveBeenCalledWith({ block: "start" }),
  );
  second.scrollIntoView.mockClear();
  frames.forEach((cb) => cb(0));
  expect(second.scrollIntoView).toHaveBeenCalledWith({ block: "start" });
});
