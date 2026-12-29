import { it, expect, vi, afterEach } from "vitest";
import { appAccount } from "./app-account";

afterEach(() => vi.unstubAllGlobals());

class ElementStub extends EventTarget {
  children: ElementStub[] = [];
  dataset = {};
  className = "";
  textContent = "";
  disabled = false;
  checked = false;
  open = false;
  classList = { add: vi.fn(), toggle: vi.fn() };
  content = { cloneNode: () => new ElementStub() };
  querySelectorAll = () => [];
  contains = () => false;
  setAttribute = vi.fn();
  focus = vi.fn();
  showModal() {
    this.open = true;
  }
  click() {
    this.dispatchEvent(new Event("click"));
  }
  append(...nodes: ElementStub[]) {
    this.children.push(...nodes);
  }
  prepend(node: ElementStub) {
    this.children.unshift(node);
  }
  replaceChildren(...nodes: ElementStub[]) {
    this.children = nodes;
  }
  replaceWith = vi.fn();
}

it.each([
  ["tomato-novel", true, true],
  ["tomato-novel", false, false],
  ["other", true, false],
] as const)(
  "keeps verification inside the ticket and confirms %s support=%s logout=%s",
  async (slug, supported, logout) => {
    const nodes = new Map<string, ElementStub>();
    function querySelector(selector: string): ElementStub {
      if (!nodes.has(selector))
        nodes.set(
          selector,
          Object.assign(new ElementStub(), { querySelector }),
        );
      return nodes.get(selector)!;
    }
    const create = () => new ElementStub();
    vi.stubGlobal("document", {
      querySelector,
      createElement: create,
      createElementNS: create,
    });
    vi.stubGlobal("addEventListener", vi.fn());
    const account = {
      display_name: "Test",
      account_id: "12345678",
      connected: true,
      session_status: "active",
      auth_method: "qr",
      last_verified_at: null,
    };
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ csrf: "mock" }))
      .mockResolvedValueOnce(
        Response.json({ account, methods: ["qr"], upstream_logout: supported }),
      )
      .mockResolvedValueOnce(
        Response.json({
          account: { ...account, last_verified_at: Date.now() },
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          upstream_logout: logout ? "confirmed" : "not_requested",
        }),
      );
    vi.stubGlobal("fetch", fetch);
    appAccount(slug);
    expect(fetch).not.toHaveBeenCalled();
    querySelector("#open-account").click();
    const view = querySelector("#account-view");
    await vi.waitFor(() =>
      expect(view.children.map((n) => n.className)).toEqual([
        "ticket",
        "actions",
      ]),
    );
    const [ticket, actions] = view.children;
    expect(ticket!.children.map((n) => n.className)).toEqual([
      "ticket-head",
      "seam",
      "ticket-meta",
    ]);
    const [head, , meta] = ticket!.children;
    expect(head!.children[1]!.children[1]!.textContent).toBe("UID 12••••78");
    const signal = head!.children[2]!;
    const [unlink, check] = actions!.children;
    expect(signal.textContent).toBe("已连接");
    check!.click();
    expect(signal.textContent).toBe("验活中");
    expect(check!.disabled && unlink!.disabled).toBe(true);
    await vi.waitFor(() => expect(signal.textContent).toBe("验活正常"));
    expect(meta!.children[1]!.children[1]!.textContent).toMatch(/^今天 /);
    expect(view.children).toEqual([ticket, actions]);
    expect(querySelector("#message")).toHaveProperty("hidden", true);
    unlink!.click();
    const question = meta!.replaceWith.mock.calls[0]![0] as ElementStub;
    const label = question.children[2];
    expect(label?.textContent).toBe(supported ? "同时注销上游登录" : undefined);
    const [cancel, accept] = actions!.children;
    expect(accept!.textContent).toBe("确认解绑");
    if (label) {
      const toggle = label.children[0]!;
      expect(toggle.checked).toBe(false);
      for (const checked of [true, false]) {
        toggle.checked = checked;
        toggle.dispatchEvent(new Event("change"));
        expect(accept!.textContent).toBe(
          checked ? "确认注销并解绑" : "确认解绑",
        );
      }
    }
    cancel!.click();
    expect(question.replaceWith).toHaveBeenCalledWith(meta);
    expect(fetch).toHaveBeenCalledTimes(3);
    unlink!.click();
    if (logout) {
      const toggle =
        meta!.replaceWith.mock.calls[1]![0].children[2].children[0];
      toggle.checked = true;
      toggle.dispatchEvent(new Event("change"));
    }
    actions!.children[1]!.click();
    expect(fetch).toHaveBeenLastCalledWith(
      `/api/me/apps/${slug}?upstream_logout=${logout}`,
      expect.objectContaining({ method: "DELETE" }),
    );
    await vi.waitFor(() => expect(view.children[0]?.className).toBe("notice"));
  },
);
