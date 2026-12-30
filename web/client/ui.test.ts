import { expect, it, vi } from "vitest";
import { on, showDialog } from "./ui";
import { connect } from "./connect";
it("records the trigger before opening and only dismisses a complete backdrop gesture", () => {
  const focus = vi.fn(),
    close = vi.fn(),
    existingClose = vi.fn();
  const box = {
    showModal: vi.fn(),
    close,
    onclose: existingClose,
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
  box.onclose!(new Event("close"));
  expect(existingClose).toHaveBeenCalledOnce();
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
        closest: () => null,
        childNodes: [],
        replaceChildren: vi.fn(),
        classList: { add: vi.fn(), remove: vi.fn() },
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
      s === ".action-error"
        ? null
        : s === ".address"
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
    expect(address.textContent).toBe(url);
    expect(code.textContent).toBe(
      `claude mcp add --transport http ${slug} "${url}"`,
    );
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
    click("复制命令");
    await Promise.resolve();
    expect(writeText).toHaveBeenCalledWith(code.textContent);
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
