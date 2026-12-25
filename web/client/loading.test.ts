import { afterEach, expect, it, vi } from "vitest";
import { delay, busyButton } from "./loading";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("skips fast responses and cancels both thresholds", () => {
  vi.useFakeTimers();
  const show = vi.fn();
  const finish = delay(show);
  vi.advanceTimersByTime(159);
  finish();
  vi.runAllTimers();
  expect(show).not.toHaveBeenCalled();
  const stop = delay(show);
  vi.advanceTimersByTime(160);
  expect(show).toHaveBeenCalledExactlyOnceWith(false);
  vi.advanceTimersByTime(3839);
  expect(show).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(1);
  expect(show).toHaveBeenLastCalledWith(true);
  stop();
  expect(vi.getTimerCount()).toBe(0);
});

function element() {
  return Object.assign(new EventTarget(), {
    isConnected: true,
    setAttribute: vi.fn(),
    removeAttribute: vi.fn(),
    classList: { add: vi.fn(), remove: vi.fn() },
    append: vi.fn(),
    remove: vi.fn(),
    replaceChildren: vi.fn(),
    querySelector: vi.fn(),
    closest: vi.fn(),
  }) as unknown as HTMLElement;
}
it("preserves the button sizing label while the busy face is overlaid", () => {
  vi.useFakeTimers();
  vi.stubGlobal("document", {
    createElement: element,
    querySelector: () => ({ content: { cloneNode: vi.fn() } }),
  });
  const action = element();
  const row = element();
  vi.mocked(action.closest).mockReturnValue(row);
  action.textContent = "保存";
  const finish = busyButton(action, "保存");
  expect(action.setAttribute).toHaveBeenCalledWith("aria-busy", "true");
  vi.advanceTimersByTime(160);
  expect(action.textContent).toBe("保存");
  expect(action.replaceChildren).not.toHaveBeenCalled();
  expect(action.append).toHaveBeenCalledOnce();
  expect(row.append).toHaveBeenCalledOnce();
  finish();
  expect(vi.getTimerCount()).toBe(0);
});
