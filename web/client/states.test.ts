import { afterEach, expect, it, vi } from "vitest";
import { enterGarden } from "./entrance";
import { account } from "./account";
import { market } from "./market";
import { copy } from "./ui";
vi.mock("./inspector", () => ({ inspector: vi.fn() }));
vi.mock("./connect", () => ({ connect: vi.fn(), base: "/mcp" }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

type StubNode = EventTarget & {
  tag: string;
  textContent: string;
  hidden: boolean;
  value: string;
  className: string;
  dataset: Record<string, string>;
  attrs: Record<string, string>;
  children: StubNode[];
  insertedAfter: StubNode[];
  parentElement: StubNode | null;
  content: { cloneNode: () => StubNode };
  classList: {
    add: ReturnType<typeof vi.fn>;
    remove: ReturnType<typeof vi.fn>;
    toggle: ReturnType<typeof vi.fn>;
  };
  focus: ReturnType<typeof vi.fn>;
  setAttribute: (k: string, v: string) => void;
  getAttribute: (k: string) => string | null;
  removeAttribute: (k: string) => void;
  hasAttribute: (k: string) => boolean;
  remove: ReturnType<typeof vi.fn>;
  after: (...items: StubNode[]) => void;
  prepend: (...items: StubNode[]) => void;
  append: (...items: StubNode[]) => void;
  replaceChildren: (...items: StubNode[]) => void;
  querySelector: (s: string) => StubNode | null;
  querySelectorAll: (s?: string) => StubNode[];
  cloneNode: () => StubNode;
  getTotalLength: () => number;
  getPointAtLength: () => { x: number; y: number };
  getComputedTextLength: () => number;
  isConnected: boolean;
};

function findIn(root: StubNode, pred: (n: StubNode) => boolean): StubNode[] {
  const out: StubNode[] = [];
  const walk = (n: StubNode) => {
    if (pred(n)) out.push(n);
    for (const c of n.children) walk(c);
  };
  walk(root);
  return out;
}

function fixture() {
  const nodes = new Map<string, StubNode>();
  function element(tag = ""): StubNode {
    const el = Object.assign(new EventTarget(), {
      tag: tag.toLowerCase(),
      textContent: "",
      hidden: true,
      value: "",
      className: "",
      dataset: { slug: "test" } as Record<string, string>,
      attrs: {} as Record<string, string>,
      children: [] as StubNode[],
      insertedAfter: [] as StubNode[],
      parentElement: null as StubNode | null,
      content: { cloneNode: () => element() },
      classList: { add: vi.fn(), remove: vi.fn(), toggle: vi.fn() },
      focus: vi.fn(),
      remove: vi.fn(),
      setAttribute(k: string, v: string) {
        el.attrs[k] = v;
        if (k === "class") el.className = v;
      },
      getAttribute(k: string) {
        return k in el.attrs ? el.attrs[k]! : null;
      },
      removeAttribute(k: string) {
        delete el.attrs[k];
      },
      hasAttribute(k: string) {
        return k in el.attrs;
      },
      after(...items: StubNode[]) {
        el.insertedAfter.push(...items);
      },
      prepend(...items: StubNode[]) {
        for (const item of items) item.parentElement = el;
        el.children.unshift(...items);
      },
      append(...items: StubNode[]) {
        for (const item of items) item.parentElement = el;
        el.children.push(...items);
      },
      replaceChildren(...items: StubNode[]) {
        for (const item of el.children) item.parentElement = null;
        for (const item of items) item.parentElement = el;
        el.children = [...items];
      },
      querySelector(s: string): StubNode | null {
        if (s.startsWith("#") || s.startsWith(".")) return node(s);
        return findIn(el, (n) => n.tag === s)[0] ?? null;
      },
      querySelectorAll(s?: string) {
        if (s === ".flower")
          return findIn(el, (n) => n.className.split(/\s+/).includes("flower"));
        return [node("first"), node("second")];
      },
      cloneNode: () => element(tag),
      getTotalLength: () => 10,
      getPointAtLength: () => ({ x: 0, y: 0 }),
      getComputedTextLength: () => 10,
      isConnected: true,
    });
    return el;
  }
  function node(id: string) {
    if (!nodes.has(id)) nodes.set(id, element());
    return nodes.get(id)!;
  }
  const doc = Object.assign(new EventTarget(), {
    querySelector: node,
    createElement: (tag: string) => element(tag),
    createElementNS: (_ns: string, tag: string) => element(tag),
    fonts: { load: vi.fn(), check: () => true, ready: Promise.resolve() },
    querySelectorAll: () => [node("first"), node("second")],
  });
  vi.stubGlobal("document", doc);
  return { node, doc };
}

it("leaves the load failure above retry and clears the busy state", async () => {
  const { node } = fixture();
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("matchMedia", () => new EventTarget());
  const fetch = vi.fn().mockRejectedValue(Error("offline"));
  vi.stubGlobal("fetch", fetch);
  await account();
  expect(node("#garden").hasAttribute("aria-busy")).toBe(false);
  expect(node("#summary").textContent).toBeTruthy();
  expect(node("#retry").hidden).toBe(false);
  expect(node("#notice").hidden).toBe(true);
  fetch.mockClear();
  node("#retry").dispatchEvent(new Event("click"));
  expect(fetch).toHaveBeenCalledWith("/api/me", expect.anything());
  expect(node("#retry").hidden).toBe(true);
  expect(node("#garden").getAttribute("aria-busy")).toBe("true");
});

it("ignores a sibling 401 after 503 and unlocks the retried garden once", async () => {
  const { node } = fixture();
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("matchMedia", () =>
    Object.assign(new EventTarget(), { matches: true }),
  );
  vi.stubGlobal(
    "setInterval",
    vi.fn(() => 1),
  );
  let respond!: (res: Response) => void;
  const late = new Promise<Response>((resolve) => {
    respond = resolve;
  });
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ csrf: "test" }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockReturnValueOnce(late)
    .mockResolvedValueOnce(Response.json({ csrf: "retry" }))
    .mockResolvedValueOnce(Response.json({ expires_at: 0 }))
    .mockResolvedValueOnce(
      Response.json([
        { id: "a", name: "App", created_at: 1, last_used_at: null },
      ]),
    );
  vi.stubGlobal("fetch", fetch);
  const garden = node("#garden");
  const scene = node("#scene");
  Object.assign(node("#card"), { close: vi.fn() });
  Object.assign(node("#avatar"), { toggleAttribute: vi.fn() });
  Object.assign(node("#waiting"), { remove: vi.fn() });
  Object.assign(node("#lock"), { firstElementChild: node("shackle") });
  await account();
  expect(node("#retry").hidden).toBe(false);
  respond(new Response(null, { status: 401 }));
  await late;
  await Promise.resolve();
  expect(scene.children).toHaveLength(0);
  expect(node("#auth").hidden).toBe(true);
  node("#retry").dispatchEvent(new Event("click"));
  await vi.waitFor(() => expect(garden.hasAttribute("aria-busy")).toBe(false));
  expect(node("#retry").hidden).toBe(true);
  expect(node("#auth").hidden).toBe(false);
  const renderedFlower = findIn(
    scene,
    (n) =>
      n.getAttribute("role") === "button" &&
      Boolean(n.getAttribute("aria-label")?.includes("App")),
  )[0];
  expect(renderedFlower).toBeTruthy();
  Object.assign(garden, { closest: () => renderedFlower });
  const showModal = vi.fn();
  Object.assign(node("#card"), { showModal });
  garden.dispatchEvent(new Event("click"));
  expect(showModal).toHaveBeenCalledOnce();
});

it.each([false, true])(
  "settles reduced motion synchronously (guest %s)",
  (guest) => {
    const { node } = fixture();
    const garden = node("#garden");
    garden.setAttribute("aria-busy", "true");
    Object.assign(node("#waiting"), { remove: vi.fn() });
    Object.assign(node("#lock"), { firstElementChild: node("shackle") });
    Object.assign(node("#scene"), {
      querySelectorAll: () => (guest ? [] : [node("flower")]),
    });
    enterGarden(garden as unknown as SVGSVGElement, false, guest, {
      matches: true,
    } as MediaQueryList);
    expect(garden.hasAttribute("aria-busy")).toBe(false);
    expect(node(".actions")).toHaveProperty("inert", false);
  },
);

it.each([
  ["在线", true],
  ["离线", false],
  ["未知", null],
])(
  "updates tool hits and shows %s without account requests",
  async (label, online) => {
    const { node, doc } = fixture();
    vi.spyOn(doc, "querySelector").mockImplementation((s) =>
      s === "#wall" ? null! : node(s),
    );
    node(".detail").dataset.slug = "tomato-novel";
    Object.assign(node("#manage"), { querySelector: node, showModal: vi.fn() });
    Object.assign(node("#message"), { querySelector: node });
    vi.stubGlobal("addEventListener", vi.fn());
    const badge = Object.assign(node("badge"), {
      closest: () => node(".detail"),
    });
    Object.assign(doc, {
      querySelectorAll: (s: string) =>
        s === ".tag.status" ? [badge] : [node("first"), node("second")],
    });
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          online === null
            ? new Response(null, { status: 503 })
            : Response.json({ "tomato-novel": online }),
        ),
    );
    node("#toolrows").querySelectorAll = (selector) =>
      selector === ".tool" ? [node("first"), node("second")] : [];
    for (const row of node("#toolrows").querySelectorAll(".tool")) {
      row.querySelectorAll = () => [];
      row.querySelector = () => null;
    }
    node("first").textContent = "video";
    market();
    await vi.waitFor(() => expect(badge.textContent).toBe(label));
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledWith(
      "/api/status",
      expect.objectContaining({
        credentials: "omit",
        signal: expect.any(AbortSignal),
      }),
    );
    const input = node("input[type=search]");
    const count = node(".library h2 small");
    const emptyState = node("#toolrows").insertedAfter.find(
      (n) =>
        findIn(n, (c) => c.tag === "button" && c.textContent === "清空搜索")
          .length > 0,
    )!;
    expect(emptyState).toBeTruthy();
    for (const [q, hits] of [
      ["video", "1 / 2"],
      ["unknown", "0 / 2"],
      ["", "2"],
    ] as const) {
      input.value = q;
      input.dispatchEvent(new Event("input"));
      expect(count.textContent).toBe(hits);
      expect(emptyState.hidden).toBe(q !== "unknown");
    }
  },
);

it("selects the failed copy and removes prior feedback", async () => {
  const { node } = fixture();
  const selectAllChildren = vi.fn(),
    remove = vi.fn();
  const code = { textContent: "address" };
  const button = Object.assign(node("copy"), {
    closest: () => ({ querySelector: () => ({ remove }) }),
    childNodes: [],
    parentElement: { querySelector: () => code },
  });
  vi.stubGlobal("navigator", {});
  vi.stubGlobal("window", { getSelection: () => ({ selectAllChildren }) });
  copy(button as unknown as HTMLElement, () => code.textContent);
  button.dispatchEvent(new Event("click"));
  await vi.waitFor(() =>
    expect(button.insertedAfter.length).toBeGreaterThan(0),
  );
  expect(selectAllChildren).toHaveBeenCalledWith(code);
  expect(remove).toHaveBeenCalled();
  const feedback = button.insertedAfter.find(
    (n) => n.getAttribute("role") === "alert",
  );
  expect(feedback?.textContent).toBeTruthy();
});
