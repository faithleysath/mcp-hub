import { it, expect } from "vitest";
import { API } from "typescript/sync";
import {
  jsx,
  render,
  renderDocument,
  raw,
  type SafeHtml,
} from "#jsx/jsx-runtime";
import { jsxDEV } from "#jsx/jsx-dev-runtime";
import { voidTags } from "../../web/jsx/types";
it("escapes each text and attribute once across both runtimes", () => {
  const value = "&<>\"'",
    escaped = "&amp;&lt;&gt;&quot;&#39;";
  const node = <b title={value}>{value}</b>;
  expect(renderDocument(jsxDEV("div", { children: node }))).toBe(
    '<!doctype html><div><b title="' + escaped + '">' + escaped + "</b></div>",
  );
  expect(Object.isFrozen(node)).toBe(true);
  expect(render(raw("<b/>"))).toBe("<b/>");
});
it("never trusts lookalike objects", () => {
  const node = raw("<b/>");
  for (const fake of [
    {},
    { [Symbol.for("SafeHtml")]: true },
    JSON.parse('{"html":"<b/>"}'),
    Object.assign({}, node),
  ]) {
    expect(render(fake)).toBe("[object Object]");
    fake.toString = () => "<b/>";
    expect(render(<>{fake as SafeHtml}</>)).toBe("&lt;b/&gt;");
  }
});
it("flattens children without dropping zero, empty strings or separators", () => {
  expect(
    render(<div>{[null, undefined, true, false, ["", 0, [<>a b</>]]]}</div>),
  ).toBe("<div>0a b</div>");
  expect(render(<span />)).toBe("<span></span>");
  expect(
    render(
      <button hidden disabled={false} aria-hidden="false" data-count={0} />,
    ),
  ).toBe('<button hidden aria-hidden="false" data-count="0"></button>');
  expect(render(<link crossorigin="" href="/x" />)).toBe(
    '<link crossorigin href="/x">',
  );
  expect(render(<img src="/x" alt="" width={0} />)).toBe(
    '<img src="/x" alt="" width="0">',
  );
});
it("enforces void content models", () => {
  for (const tag of voidTags) {
    expect(render(jsx(tag, {}))).toBe("<" + tag + ">");
    expect(() => jsx(tag, { children: "" })).toThrow();
  }
});
it.each([
  "style",
  "ONload",
  "onclick",
  "srcdoc",
  "dangerouslySetInnerHTML",
  "className",
  "htmlFor",
  "key",
  "foo-bar",
  "aria-unknown",
  "bad name",
  "__proto__",
  "constructor",
  "prototype",
])("rejects attribute %s", (name) =>
  expect(() => jsx("div", { [name]: "x" })).toThrow(),
);
it("enforces runtime types and external scripts", () => {
  for (const [tag, props] of [
    ["bad", {}],
    ["style", {}],
    ["div", { hidden: "true" }],
    ["div", { "aria-hidden": true }],
    ["div", { "aria-hidden": "yes" }],
    ["svg", { width: NaN }],
    ["svg", { height: Infinity }],
    ["script", { src: "/x" }],
    ["script", { type: "module", src: "//x" }],
    ["script", { type: "module", src: "/x", children: "alert()" }],
  ] as const)
    expect(() => jsx(tag, props)).toThrow();
  expect(() => jsx("div", {}, 1)).toThrow();
  expect(render(<script type="module" src="/x" />)).toBe(
    '<script type="module" src="/x"></script>',
  );
});
it.each([
  " Javascript:bad",
  "VBSCRIPT:bad",
  "data:text/html,bad",
  "/x\ny",
  "/x\x7f",
])("rejects unsafe URL %s", (url) => {
  expect(() => jsx("a", { href: url })).toThrow();
  expect(() => jsx("img", { src: url })).toThrow();
});
it("diagnoses an unclosed tag", () => {
  const api = new API();
  try {
    const result = api.transpileModule("const bad=<div>", {
      fileName: "bad.tsx",
      reportDiagnostics: true,
    });
    expect(result.diagnostics?.map((d) => d.code)).toContain(17008);
  } finally {
    api.close();
  }
});
function negativeTypes() {
  // @ts-expect-error misspelled attribute
  <div clas="x" />;
  // @ts-expect-error not a boolean
  <input disabled="true" />;
  // @ts-expect-error required alt
  <img src="/x" />;
  // @ts-expect-error inline style
  <p style="" />;
  // @ts-expect-error event handler
  <p onclick="" />;
  // @ts-expect-error React alias
  <div className="x" />;
  // @ts-expect-error no void children
  <br>x</br>;
  // @ts-expect-error no inline script
  <script type="module" src="/x">
    x
  </script>;
  // @ts-expect-error external module only
  <script type="module" src="https://example.test/x" />;
  // @ts-expect-error untrusted object
  const fake: SafeHtml = {};
}
