import { it, expect, vi, afterEach } from "vitest";
import { appAccount } from "./app-account";

afterEach(() => vi.unstubAllGlobals());

class ElementStub extends EventTarget {
  children: ElementStub[] = [];
  dataset: Record<string, string> = {};
  attrs: Record<string, string> = {};
  tag = "";
  className = "";
  textContent = "";
  type = "";
  disabled = false;
  checked = false;
  open = false;
  hidden = false;
  classList = { add: vi.fn(), toggle: vi.fn() };
  content = { cloneNode: () => new ElementStub() };
  querySelectorAll = () => [];
  contains = () => false;
  setAttribute = vi.fn((k: string, v: string) => {
    this.attrs[k] = v;
  });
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
  replaceWith(next: ElementStub) {
    if (this.parent) {
      const idx = this.parent.children.indexOf(this);
      if (idx >= 0) {
        next.parent = this.parent;
        this.parent.children[idx] = next;
      }
    }
    this.lastReplacement = next;
  }
  parent: ElementStub | null = null;
  lastReplacement: ElementStub | null = null;
}

function findNodes(
  root: ElementStub,
  pred: (node: ElementStub) => boolean,
): ElementStub[] {
  const out: ElementStub[] = [];
  const walk = (n: ElementStub) => {
    if (pred(n)) out.push(n);
    for (const c of n.children) walk(c);
  };
  walk(root);
  return out;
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
    const create = (tag: string) =>
      Object.assign(new ElementStub(), { tag: tag.toLowerCase() });
    vi.stubGlobal("document", {
      querySelector,
      createElement: create,
      createElementNS: (_ns: string, tag: string) => create(tag),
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
      expect(findNodes(view, (n) => n.className === "ticket")).toHaveLength(1),
    );
    const ticket = findNodes(view, (n) => n.className === "ticket")[0]!;
    const button = (label: string) =>
      findNodes(view, (n) => n.tag === "button" && n.textContent === label)[0];
    const meta = findNodes(ticket, (n) => n.className === "ticket-meta")[0]!;
    // Track parent references for replaceWith swapping.
    for (const c of ticket.children) c.parent = ticket;
    expect(
      findNodes(ticket, (n) => n.textContent.includes("12••••78")).length,
    ).toBeGreaterThan(0);
    const check = button("立即验活");
    const unlink = button("解绑账号");
    expect(check && unlink).toBeTruthy();
    check!.click();
    expect(check!.disabled && unlink!.disabled).toBe(true);
    await vi.waitFor(() =>
      expect(
        findNodes(ticket, (n) => n.textContent === "验活正常").length,
      ).toBe(1),
    );
    expect(querySelector("#message").hidden).toBe(true);
    unlink!.click();
    const question = meta.lastReplacement!;
    const checkbox = () =>
      findNodes(question, (n) => n.tag === "input" && n.type === "checkbox")[0];
    expect(Boolean(checkbox())).toBe(supported);
    if (supported) {
      const toggle = checkbox()!;
      expect(toggle.checked).toBe(false);
      toggle.checked = true;
      toggle.dispatchEvent(new Event("change"));
      expect(button("确认注销并解绑")).toBeTruthy();
      toggle.checked = false;
      toggle.dispatchEvent(new Event("change"));
      expect(button("确认解绑")).toBeTruthy();
    } else {
      expect(button("确认解绑")).toBeTruthy();
    }
    button("取消")!.click();
    expect(fetch).toHaveBeenCalledTimes(3);
    button("解绑账号")!.click();
    if (logout) {
      const q2 = meta.lastReplacement!;
      const toggle = findNodes(
        q2,
        (n) => n.tag === "input" && n.type === "checkbox",
      )[0]!;
      toggle.checked = true;
      toggle.dispatchEvent(new Event("change"));
      button("确认注销并解绑")!.click();
    } else {
      button("确认解绑")!.click();
    }
    expect(fetch).toHaveBeenLastCalledWith(
      `/api/me/apps/${slug}?upstream_logout=${logout}`,
      expect.objectContaining({ method: "DELETE" }),
    );
    await vi.waitFor(() =>
      expect(findNodes(view, (n) => n.className === "notice")).toHaveLength(1),
    );
  },
);
