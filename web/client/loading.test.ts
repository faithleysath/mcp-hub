import { afterEach, expect, it, vi } from "vitest";
import { delay, busyButton } from "./loading";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("skips fast responses and cleans up both delay timers", () => {
  vi.useFakeTimers();
  const show = vi.fn();
  const finish = delay(show);
  finish();
  vi.runAllTimers();
  expect(show).not.toHaveBeenCalled();
  const stop = delay(show);
  vi.runOnlyPendingTimers();
  expect(show).toHaveBeenCalledWith(false);
  vi.runOnlyPendingTimers();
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

it("toggles aria-busy and keeps visible button text intact until finished", () => {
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
  vi.runOnlyPendingTimers();
  expect(action.textContent).toBe("保存");
  finish();
  expect(action.removeAttribute).toHaveBeenCalledWith("aria-busy");
  expect(vi.getTimerCount()).toBe(0);
});
