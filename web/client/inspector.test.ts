import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { outputPanel, rawPanel } from "./inspector";

class ElementStub extends EventTarget {
  childNodes: (ElementStub | string)[] = [];
  dataset = {};
  classList = { add: vi.fn() };
  constructor(readonly tag: string) {
    super();
  }
  append(...children: (ElementStub | string)[]) {
    this.childNodes.push(...children);
  }
  remove() {}
  setAttribute() {}
  get textContent(): string {
    return this.childNodes
      .map((c) => (typeof c === "string" ? c : c.textContent))
      .join("");
  }
  set textContent(value: string) {
    this.childNodes = [value];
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
