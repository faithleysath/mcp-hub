import { expect, it, vi } from "vitest";
import { confirmButton, on, showDialog, submitOnEnter, vault } from "./ui";
import { connect } from "./connect";
it("records the trigger before opening and only dismisses a complete backdrop gesture", () => {
  const focus = vi.fn(),
    close = vi.fn();
  const box = {
    showModal: vi.fn(),
    close,
    getBoundingClientRect: () => ({ left: 10, top: 10, right: 90, bottom: 90 }),
  } as unknown as HTMLDialogElement;
  showDialog(box, { focus } as unknown as HTMLElement);
  const event = (x: number, id = 1) =>
    ({
      target: box,
      clientX: x,
      clientY: 20,
      button: 0,
      pointerId: id,
    }) as unknown as PointerEvent;
  box.onpointerdown!(event(20));
  box.onpointerup!(event(5));
  box.onpointerdown!(event(5));
  box.onpointerup!(event(20));
  box.onpointerdown!(event(5));
  box.onpointerup!(event(5, 2));
  box.onpointerdown!(event(5));
  box.onpointercancel!(event(5));
  box.onpointerup!(event(5));
  expect(close).not.toHaveBeenCalled();
  box.onpointerdown!(event(5));
  box.onpointerup!(event(5));
  expect(close).toHaveBeenCalledOnce();
  expect(focus).toHaveBeenCalledBefore(vi.mocked(box.showModal));
  expect(box.onclose).toBeFalsy();
});

it("keeps one-time values inline until explicit collapse", () => {
  const remove = vi.fn();
  vi.stubGlobal("document", {
    createElement: (tagName: string) =>
      Object.assign(new EventTarget(), {
        tagName,
        childNodes: [] as Node[],
        classList: { add: vi.fn() },
        remove,
        append(...children: Node[]) {
          this.childNodes.push(...children);
        },
      }),
  });
  try {
    const card = vault("example");
    expect(card.tagName).toBe("div");
    card.dispatchEvent(new Event("click"));
    expect(remove).not.toHaveBeenCalled();
    const collapse = card.childNodes[3];
    expect(collapse.textContent).toBe("收起");
    collapse.dispatchEvent(new Event("click"));
    expect(remove).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
  }
});

it("requires confirmation after displaying the maintenance warning", () => {
  vi.stubGlobal("document", { createElement: () => new EventTarget() });
  try {
    const reset = vi.fn();
    const button = confirmButton(
      "恢复默认",
      reset,
      "恢复默认也会解除维护，确认恢复？",
    );
    button.dispatchEvent(new Event("click"));
    expect(button.textContent).toContain("解除维护");
    expect(reset).not.toHaveBeenCalled();
    button.dispatchEvent(new Event("click"));
    expect(reset).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each(["hub", "bilibili"])("%s auth and copy", async (slug) => {
  const writeText = vi.fn();
  vi.useFakeTimers();
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const buttons: HTMLButtonElement[] = [];
  vi.stubGlobal("document", {
    createElement(tag: string) {
      const n = Object.assign(new EventTarget(), {
        click(this: EventTarget) {
          this.dispatchEvent(new Event("click"));
        },
        setAttribute: vi.fn(),
        removeAttribute: vi.fn(),
        querySelector: vi.fn(),
        childNodes: [],
        classList: { add: vi.fn() },
      });
      if (tag === "button") buttons.push(n as unknown as HTMLButtonElement);
      return n;
    },
  });
  let folded = false;
  const code = {
    textContent: "",
    classList: { toggle: (_: string, value = !folded) => (folded = value) },
    replaceChildren() {
      this.textContent = "";
    },
    append(s: unknown) {
      if (typeof s === "string") this.textContent += s;
    },
  };
  const address = { ...code };
  const link = { hidden: false, textContent: "" };
  const root = {
    dataset: { slug },
    append: vi.fn(),
    replaceChildren: vi.fn(),
    querySelector: (s: string): unknown =>
      s === ".address"
        ? { querySelector: () => address, append: vi.fn() }
        : s === "code"
          ? code
          : s === "a"
            ? link
            : root,
  };
  const click = (label: string) =>
    buttons
      .find((b) => b.textContent === label)!
      .dispatchEvent(new Event("click"));
  try {
    const suffix = slug === "hub" ? "" : "/bilibili";
    const url = "https://mcp.isok.dev/mcp" + suffix;
    const oauth = url;
    connect(root as unknown as HTMLElement, url);
    const publicCurl = buttons.find((b) => b.textContent === "curl")!;
    expect(address.textContent).toBe(url);
    expect(code.textContent).toBe(
      `claude mcp add --transport http ${slug} "${url}"`,
    );
    expect(publicCurl.hidden).toBe(true);
    expect(link.hidden).toBe(false);
    expect(link.textContent).toContain("我的空间");
    expect(address.textContent).toBe(oauth);
    click("复制");
    await Promise.resolve();
    expect(writeText).toHaveBeenCalledWith(oauth);
    expect(code.textContent).toBe(
      `claude mcp add --transport http ${slug} "${oauth}"`,
    );
    click("Cursor");
    expect(JSON.parse(code.textContent)).toEqual({
      mcpServers: { [slug]: { url: oauth } },
    });
    click("Codex");
    expect(code.textContent).toBe(`codex mcp add ${slug} --url "${oauth}"`);
    click("带 Key");
    expect(address.textContent).toBe(url);
    expect(publicCurl.hidden).toBe(false);
    expect(code.textContent).toContain("MCP_HUB_API_KEY");
    click("curl");
    expect(link.hidden).toBe(false);
    expect(folded).toBe(true);
    click("复制命令");
    await Promise.resolve();
    expect(writeText).toHaveBeenCalledWith(
      expect.stringMatching(/mcp.*Bearer.*tools\/list/),
    );
    click("展开完整命令");
    expect(folded).toBe(false);
    click("OAuth");
    expect(code.textContent).toMatch(/^claude /);
    expect(link.hidden).toBe(false);
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("blocks repeat requests until an async action finishes", async () => {
  const action = Object.assign(new EventTarget(), {
    textContent: "保存",
    setAttribute: vi.fn(),
    removeAttribute: vi.fn(),
    querySelector: vi.fn(),
  }) as unknown as HTMLButtonElement;
  const submit = vi.fn(async () => {});
  on(action, submit);
  action.dispatchEvent(new Event("click"));
  action.dispatchEvent(new Event("click"));
  expect(action.disabled).toBe(true);
  expect(submit).toHaveBeenCalledOnce();
  await Promise.resolve();
  expect(action.disabled).toBe(false);
});

it("does not submit on IME confirmation or key repeat", () => {
  const field = new EventTarget() as HTMLInputElement,
    click = vi.fn();
  submitOnEnter(field, { click } as unknown as HTMLButtonElement);
  for (const flags of [{ isComposing: true }, { repeat: true }, {}])
    field.dispatchEvent(
      Object.assign(new Event("keydown"), { key: "Enter", ...flags }),
    );
  expect(click).toHaveBeenCalledOnce();
});
