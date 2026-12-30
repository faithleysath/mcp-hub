import { afterEach, expect, it, vi } from "vitest";
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
});
it.each([200, 403, 409, 413, 503, 0])(
  "passes an AbortSignal and unlocks UI on failed decision (%i)",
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
    let seenSignal: AbortSignal | undefined;
    vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
      seenSignal = init?.signal ?? undefined;
      if (!status) throw Error("offline");
      return Response.json({ redirectUrl: "/done" }, { status });
    });
    await import("./consent");
    button.dispatchEvent(new Event("click"));
    await vi.waitFor(() => expect(button.removeAttribute).toHaveBeenCalled());
    expect(seenSignal).toBeInstanceOf(AbortSignal);
    if (status === 200) {
      expect(assign).toHaveBeenCalledWith("/done");
    } else {
      expect(nodes["#approve"].hidden).toBe(true);
      expect(nodes["#failed"].hidden).toBe(false);
      expect(nodes["[role=alert]"].textContent).toBeTruthy();
      expect(assign).not.toHaveBeenCalled();
    }
  },
);
