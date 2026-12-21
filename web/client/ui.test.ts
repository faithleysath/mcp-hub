import { expect, it, vi } from "vitest";
import { on, showDialog, submitOnEnter, vault } from "./ui";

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
