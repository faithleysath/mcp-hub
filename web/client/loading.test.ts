import { afterEach, expect, it, vi } from "vitest";
import { delay, readRegion, busyButton } from "./loading";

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
it("only paints the latest filter and leaves the last chart intact on failure", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("document", { createElement: element });
  const root = element(),
    slot = element(),
    paint = vi.fn(),
    failed = vi.fn();
  const options = { slot, failed };
  let resolve!: (value: string) => void;
  const old = new Promise<string>((done) => {
    resolve = done;
  });
  const first = readRegion(root, "7d", () => old, paint, options);
  await readRegion(root, "30d", async () => "30d", paint, options);
  resolve("7d");
  await first;
  expect(paint).toHaveBeenCalledExactlyOnceWith("30d", false);
  await readRegion(
    root,
    "7d",
    async () => {
      throw Error();
    },
    paint,
    options,
  );
  expect(failed).toHaveBeenCalledOnce();
  expect(root.replaceChildren).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});
it("preserves feedback after a rejected submission and requires a new verification", async () => {
  const summary = { value: "工具超时" },
    detail = {
      value: "最后一张图读取超时，请协助核对",
      setCustomValidity: vi.fn(),
    };
  const send = element(),
    output = element(),
    status = element(),
    inbox = Object.assign(element(), { focus: vi.fn() }),
    head = element();
  const form = Object.assign(element(), {
    elements: {
      summary,
      detail,
      service: { value: "bilibili" },
      kind: { value: "bug" },
    },
    reset: vi.fn(),
    querySelectorAll: () => [summary, detail],
    querySelector: (s: string) =>
      s === "button" ? send : s === "output" ? output : element(),
  });
  const box = { querySelector: () => form, showModal: vi.fn() };
  let verify: (s: string) => void = () => {};
  vi.stubGlobal("document", {
    head,
    createElement: element,
    querySelector: (s: string) =>
      s === "#feedback"
        ? box
        : s === ".inbox"
          ? inbox
          : s === "#verification"
            ? status
            : null,
  });
  vi.stubGlobal("location", { hash: "" });
  vi.stubGlobal("addEventListener", vi.fn());
  const reset = vi.fn();
  vi.stubGlobal("turnstile", {
    render: (_: string, options: any) => {
      verify = options.callback;
      return "fixture";
    },
    reset,
  });
  const post = vi.fn(async () =>
    Response.json({ message: "请检查输入" }, { status: 400 }),
  );
  vi.stubGlobal("fetch", post);
  await import("./feedback");
  inbox.dispatchEvent(new Event("click"));
  const script = vi.mocked(head.append).mock.calls[0][0] as HTMLScriptElement;
  script.onload!(new Event("load"));
  verify("fixture");
  const submit = () => form.dispatchEvent(new Event("submit"));
  submit();
  submit();
  await vi.waitFor(() => expect(reset).toHaveBeenCalledOnce());
  submit();
  expect(post).toHaveBeenCalledOnce();
  expect(form.reset).not.toHaveBeenCalled();
  expect(detail.value).toContain("最后一张图");
  expect(output.textContent).toBe("请检查输入");
});
