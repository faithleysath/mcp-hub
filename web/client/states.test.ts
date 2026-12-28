import { afterEach, expect, it, vi } from "vitest";
import { enterGarden } from "./entrance";
import * as drawing from "./drawing";
import { account } from "./account";
import { market } from "./market";
import { copy } from "./ui";
vi.mock("./inspector", () => ({ inspector: vi.fn() }));
vi.mock("./connect", () => ({ connect: vi.fn(), base: "/mcp" }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function fixture() {
  const nodes = new Map<string, ReturnType<typeof element>>();
  function element() {
    return Object.assign(new EventTarget(), {
      textContent: "",
      hidden: true,
      value: "",
      dataset: { slug: "test" },
      content: { cloneNode: vi.fn() },
      focus: vi.fn(),
      setAttribute: vi.fn(),
      removeAttribute: vi.fn(),
      after: vi.fn(),
      prepend: vi.fn(),
      append: vi.fn(),
    });
  }
  function node(id: string) {
    if (!nodes.has(id)) nodes.set(id, element());
    return nodes.get(id)!;
  }
  const doc = Object.assign(new EventTarget(), {
    querySelector: node,
    createElement: node,
    fonts: { load: vi.fn() },
    querySelectorAll: () => [node("first"), node("second")],
  });
  vi.stubGlobal("document", doc);
  return { node, doc };
}

it("leaves the load failure above retry and clears the busy state", async () => {
  const { node } = fixture();
  vi.stubGlobal("window", new EventTarget());
  vi.stubGlobal("matchMedia", () => new EventTarget());
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(Error("offline")));
  await account();
  expect(node("#garden").removeAttribute).toHaveBeenCalledWith("aria-busy");
  expect(node("#summary").textContent).toContain("花园读取失败");
  expect(node("#retry").hidden).toBe(false);
  expect(node("#notice").hidden).toBe(true);
  node("#retry").dispatchEvent(new Event("click"));
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(node("#retry").hidden).toBe(true);
  expect(node("#garden").setAttribute).toHaveBeenCalledWith(
    "aria-busy",
    "true",
  );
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
  let locked = false;
  garden.setAttribute.mockImplementation((key) => {
    if (key === "aria-busy") locked = true;
  });
  garden.removeAttribute.mockImplementation((key) => {
    if (key === "aria-busy") locked = false;
  });
  Object.assign(garden, { querySelector: node, hasAttribute: () => locked });
  Object.assign(node("#card"), { close: vi.fn() });
  Object.assign(node("#avatar"), { toggleAttribute: vi.fn() });
  Object.assign(node("#waiting"), { remove: vi.fn() });
  Object.assign(node("#lock"), { firstElementChild: node("shackle") });
  Object.assign(node("#scene"), { querySelectorAll: () => [node("flower")] });
  const draw = vi.spyOn(drawing, "draw").mockImplementation(() => {});
  await account();
  expect(node("#retry").hidden).toBe(false);
  respond(new Response(null, { status: 401 }));
  await late;
  await Promise.resolve();
  expect(draw).not.toHaveBeenCalled();
  expect(node("#auth").hidden).toBe(true);
  expect(setInterval).not.toHaveBeenCalled();
  node("#retry").dispatchEvent(new Event("click"));
  await vi.waitFor(() => expect(setInterval).toHaveBeenCalledTimes(1));
  expect(locked).toBe(false);
  expect(node("#retry").hidden).toBe(true);
  expect(node("#auth").textContent).toBe("退出");
  expect(node("flower").setAttribute).toHaveBeenCalledWith("tabindex", "0");
  expect(draw.mock.calls[0][2][0].id).toBe("a");
  const flower = Object.assign(node("flower"), {
    parentElement: { dataset: { client: "a" } },
    classList: { add: vi.fn() },
    querySelector: () => ({ cloneNode: () => node("sample") }),
  });
  Object.assign(garden, { closest: () => flower });
  Object.assign(node("#sample"), { replaceChildren: vi.fn() });
  Object.assign(node("#status"), { classList: { toggle: vi.fn() } });
  const showModal = vi.fn();
  Object.assign(node("#card"), { showModal });
  garden.dispatchEvent(new Event("click"));
  expect(showModal).toHaveBeenCalledOnce();
});

it.each([false, true])(
  "settles reduced motion synchronously (guest %s)",
  (guest) => {
    const { node } = fixture();
    const garden = node("#garden") as unknown as SVGSVGElement;
    Object.assign(node("#waiting"), { remove: vi.fn() });
    Object.assign(node("#lock"), { firstElementChild: node("shackle") });
    Object.assign(node("#scene"), {
      querySelectorAll: () => (guest ? [] : [node("flower")]),
    });
    enterGarden(garden, false, guest, { matches: true } as MediaQueryList);
    expect(node("#scene").setAttribute).toHaveBeenCalledWith("opacity", "1");
    expect(node("#lock").setAttribute).toHaveBeenCalledWith(
      "opacity",
      guest ? "1" : "0",
    );
    expect(node(".bell").setAttribute).toHaveBeenCalledWith(
      "opacity",
      guest ? "0" : "1",
    );
    expect(garden.removeAttribute).toHaveBeenCalledWith("aria-busy");
    expect(node(".actions")).toHaveProperty("inert", false);
    if (!guest)
      expect(node("flower").setAttribute).toHaveBeenCalledWith("tabindex", "0");
  },
);

it("does not fetch on a detail page without a status badge", () => {
  const { node, doc } = fixture();
  vi.spyOn(doc, "querySelector").mockImplementation((s) =>
    s === "#wall" ? null! : node(s),
  );
  vi.spyOn(doc, "querySelectorAll").mockReturnValue([]);
  vi.stubGlobal("fetch", vi.fn());
  market();
  expect(fetch).not.toHaveBeenCalled();
});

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
    const badge = Object.assign(node("badge"), {
      closest: () => node("service"),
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
            : Response.json({ test: online }),
        ),
    );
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
    for (const [q, hits] of [
      ["video", "1 / 2"],
      ["unknown", "0 / 2"],
      ["", "2"],
    ]) {
      input.value = q;
      input.dispatchEvent(new Event("input"));
      expect(count.textContent).toBe(hits);
      expect(node("div").hidden).toBe(q !== "unknown");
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
    classList: { remove: vi.fn() },
    replaceChildren: vi.fn(),
    querySelector: vi.fn(),
    parentElement: { querySelector: () => code },
  });
  vi.stubGlobal("navigator", {});
  vi.stubGlobal("window", { getSelection: () => ({ selectAllChildren }) });
  copy(button as unknown as HTMLElement, () => code.textContent);
  button.dispatchEvent(new Event("click"));
  await vi.waitFor(() => expect(button.after).toHaveBeenCalled());
  expect(selectAllChildren).toHaveBeenCalledWith(code);
  expect(remove).toHaveBeenCalled();
  expect(node("span").textContent).toContain("手动复制");
});
