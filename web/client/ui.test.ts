import { expect, it, vi } from "vitest";
import { confirmButton, on, showDialog, submitOnEnter, vault } from "./ui";
import { account, session } from "./account";
import { connect } from "./connect";
import { changes } from "./admin/audit";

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

it("shows only changed policy fields, including additions and removals", () => {
  expect(
    changes(
      { a: { minute: 10, burst: 2 }, b: false },
      { a: { minute: 20, burst: 2 }, c: true },
      "limits",
    ),
  ).toEqual([
    "limits.a.minute：10 → 20",
    "limits.b：false → —",
    "limits.c：— → true",
  ]);
  expect(changes({}, {}, "services")).toEqual([]);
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

it("pasting an invitation only fills the field; Enter explicitly activates", async () => {
  vi.useFakeTimers();
  const fetch = vi.fn(async () =>
    Response.json({ status: "pending", login: "guest" }),
  );
  const elements: HTMLElement[] = [];
  vi.stubGlobal("fetch", fetch);
  vi.stubGlobal("location", { reload: vi.fn() });
  vi.stubGlobal("document", {
    querySelector: () => ({ content: { cloneNode: vi.fn() } }),
    createElement(tagName: string) {
      const node = Object.assign(new EventTarget(), {
        tagName,
        append: vi.fn(),
        setAttribute: vi.fn(),
        classList: { add: vi.fn() },
        click(this: EventTarget) {
          this.dispatchEvent(new Event("click"));
        },
      });
      elements.push(node as unknown as HTMLElement);
      return node;
    },
  });
  try {
    await session();
    await account(
      { replaceChildren: vi.fn(), append: vi.fn() } as unknown as HTMLElement,
      {},
    );
    expect(elements.find((n) => n.textContent === "激活账号")?.tagName).toBe(
      "h2",
    );
    const field = elements.find(
      (n) => n.tagName === "input",
    ) as HTMLInputElement;
    field.value = "example";
    field.dispatchEvent(new Event("paste"));
    await vi.runAllTimersAsync();
    expect(fetch).toHaveBeenCalledOnce();
    field.dispatchEvent(Object.assign(new Event("keydown"), { key: "Enter" }));
    await vi.runAllTimersAsync();
    expect(fetch).toHaveBeenCalledWith(
      "/api/me/activate",
      expect.objectContaining({ method: "POST" }),
    );
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("switches auth, folds curl visually and copies the full command", async () => {
  const writeText = vi.fn();
  vi.useFakeTimers();
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const buttons: HTMLButtonElement[] = [];
  vi.stubGlobal("document", {
    createElement(tag: string) {
      const n = Object.assign(new EventTarget(), {
        setAttribute: vi.fn(),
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
  const link = { hidden: false };
  const root = {
    dataset: { slug: "bilibili" },
    append: vi.fn(),
    replaceChildren: vi.fn(),
    querySelector: (s: string): unknown =>
      s === "code" ? code : s === "a" ? link : root,
  };
  const click = (label: string) =>
    buttons
      .find((b) => b.textContent === label)!
      .dispatchEvent(new Event("click"));
  try {
    connect(
      root as unknown as HTMLElement,
      "https://mcp.isok.dev/mcp/bilibili",
    );
    expect(link.hidden).toBe(true);
    click("带 Key");
    click("curl");
    expect(link.hidden).toBe(false);
    expect(folded).toBe(true);
    click("复制命令");
    await Promise.resolve();
    expect(writeText).toHaveBeenCalledWith(
      expect.stringMatching(/bilibili.*Bearer.*tools\/list/),
    );
    click("展开完整命令");
    expect(folded).toBe(false);
    click("匿名");
    expect(code.textContent).not.toContain("Bearer");
    expect(link.hidden).toBe(true);
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("blocks repeat requests until an async action finishes", async () => {
  const action = new EventTarget() as HTMLButtonElement;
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
