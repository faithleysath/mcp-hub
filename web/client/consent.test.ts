import { afterEach, expect, it, vi } from "vitest";
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
});
it.each([200, 403, 409, 413, 503, 0])(
  "waits for denial and ends a failed decision (%i)",
  async (status) => {
    const button = Object.assign(new EventTarget(), {
      value: "deny",
      textContent: "拒绝",
      setAttribute: vi.fn(),
      removeAttribute: vi.fn(),
    });
    const nodes: Record<string, any> = {
      "[data-nonce]": {
        dataset: { nonce: "fixture" },
        classList: { toggle: vi.fn() },
      },
      "#client": { textContent: "Example" },
    };
    vi.stubGlobal("document", {
      querySelector: (s: string) => (nodes[s] ??= { focus: vi.fn() }),
      querySelectorAll: (s: string) => (s === "button" ? [button] : []),
    });
    const assign = vi.fn();
    vi.stubGlobal("window", { location: { assign } });
    const timeout = vi.spyOn(AbortSignal, "timeout");
    vi.stubGlobal("fetch", async () => {
      if (!status) throw Error("offline");
      return Response.json({ redirectUrl: "/done" }, { status });
    });
    await import("./consent");
    button.dispatchEvent(new Event("click"));
    expect(button.textContent).toBe("正在拒绝");
    expect(timeout).toHaveBeenCalledWith(10000);
    await vi.waitFor(() => expect(button.removeAttribute).toHaveBeenCalled());
    if (status === 200) {
      expect(button.textContent).toBe("已拒绝");
      expect(assign).toHaveBeenCalledWith("/done");
    } else {
      expect(nodes["#approve"].hidden).toBe(true);
      expect(nodes["#failed"].hidden).toBe(false);
      expect(nodes["[role=alert]"].textContent).toBe(
        [403, 409].includes(status)
          ? "连接已失效，请从应用重新发起"
          : "暂时无法确认连接结果",
      );
      expect(assign).not.toHaveBeenCalled();
    }
  },
);
