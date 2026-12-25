import { afterEach, expect, it, vi } from "vitest";
import { account } from "./account";
import { market } from "./market";
import { copy } from "./ui";
vi.mock("./connect", () => ({ connect: vi.fn(), base: "/mcp" }));

afterEach(() => vi.unstubAllGlobals());

function fixture() {
  const nodes = new Map<string, ReturnType<typeof element>>();
  function element() {
    return Object.assign(new EventTarget(), {
      textContent: "",
      hidden: true,
      value: "",
      dataset: { slug: "test" },
      content: { cloneNode: vi.fn() },
      focus: vi.fn(),
      setAttribute: vi.fn(),
      removeAttribute: vi.fn(),
      after: vi.fn(),
      prepend: vi.fn(),
      append: vi.fn(),
    });
  }
  function node(id: string) {
    if (!nodes.has(id)) nodes.set(id, element());
    return nodes.get(id)!;
  }
  const doc = Object.assign(new EventTarget(), {
    querySelector: node,
    createElement: node,
    fonts: { load: vi.fn() },
    querySelectorAll: () => [node("first"), node("second")],
  });
  vi.stubGlobal("document", doc);
  return { node, doc };
}

it("leaves the load failure above retry and clears the busy state", async () => {
  const { node } = fixture();
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("matchMedia", () => new EventTarget());
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(Error("offline")));
  await account();
  expect(node("#garden").removeAttribute).toHaveBeenCalledWith("aria-busy");
  expect(node("#summary").textContent).toContain("花园读取失败");
  expect(node("#retry").hidden).toBe(false);
  expect(node("#notice").hidden).toBe(true);
});

it("updates tool hits and resets the empty search", () => {
  const { node, doc } = fixture();
  vi.spyOn(doc, "querySelector").mockImplementation((s) =>
    s === "#wall" ? null! : node(s),
  );
  node("first").textContent = "video";
  market();
  const input = node("input[type=search]");
  const count = node(".library h2 small");
  for (const [q, hits] of [
    ["video", "1 / 2"],
    ["unknown", "0 / 2"],
    ["", "2"],
  ]) {
    input.value = q;
    input.dispatchEvent(new Event("input"));
    expect(count.textContent).toBe(hits);
    expect(node("div").hidden).toBe(q !== "unknown");
  }
});

it("selects the failed copy and removes prior feedback", async () => {
  const { node } = fixture();
  const selectAllChildren = vi.fn(),
    remove = vi.fn();
  const code = { textContent: "address" };
  const button = Object.assign(node("copy"), {
    closest: () => ({ querySelector: () => ({ remove }) }),
    childNodes: [],
    classList: { remove: vi.fn() },
    replaceChildren: vi.fn(),
    querySelector: vi.fn(),
    parentElement: { querySelector: () => code },
  });
  vi.stubGlobal("navigator", {});
  vi.stubGlobal("window", { getSelection: () => ({ selectAllChildren }) });
  copy(button as unknown as HTMLElement, () => code.textContent);
  button.dispatchEvent(new Event("click"));
  await vi.waitFor(() => expect(button.after).toHaveBeenCalled());
  expect(selectAllChildren).toHaveBeenCalledWith(code);
  expect(remove).toHaveBeenCalled();
  expect(node("span").textContent).toContain("手动复制");
});
