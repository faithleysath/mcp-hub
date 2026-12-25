import {
  type Elements,
  ariaValues,
  geometry,
  validTag,
  validAttribute,
  voidTags,
  svgTags,
  booleans,
} from "./types";
declare const brand: unique symbol;
export type SafeHtml = { readonly [brand]: true };
type Child =
  SafeHtml | string | number | boolean | null | undefined | readonly Child[];
export namespace JSX {
  export type Element = SafeHtml;
  export type IntrinsicElements = Elements<Child>;
  export interface ElementChildrenAttribute {
    children: unknown;
  }
}
const trusted = new WeakMap<object, string>();
export function raw(html: string): SafeHtml {
  const node = Object.freeze({}) as SafeHtml;
  trusted.set(node, html);
  return node;
}
const escape = (v: unknown) =>
  String(v)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
export function render(value: Child): string {
  if (value == null || typeof value === "boolean") return "";
  if (Array.isArray(value)) return value.map(render).join("");
  return trusted.get(value as object) ?? escape(value);
}
export const renderDocument = (node: SafeHtml) =>
  "<!doctype html>" + render(node);
export const Fragment = ({ children }: { children?: Child }) =>
  raw(render(children));
export function localScript(src: unknown) {
  return typeof src === "string" && /^\/(?!\/)[A-Za-z0-9._/-]+$/.test(src);
}
function attribute(tag: string, name: string, value: unknown) {
  if (!validAttribute(tag, name)) throw Error("Invalid attribute " + name);
  if (value === undefined) return "";
  if (booleans.some((b) => b === name)) {
    if (typeof value !== "boolean") throw Error(name);
    return value ? " " + name : "";
  }
  if (
    typeof value !== "string" &&
    !(
      typeof value === "number" &&
      Number.isFinite(value) &&
      (name.startsWith("data-") || geometry.some((a) => a === name))
    )
  )
    throw Error(name);
  if (
    Object.hasOwn(ariaValues, name) &&
    !ariaValues[name as keyof typeof ariaValues].some((v) => v === value)
  )
    throw Error(name);
  if (name === "crossorigin") {
    if (value === "") return " crossorigin";
    if (value !== "anonymous" && value !== "use-credentials") throw Error(name);
  }
  if (
    (name === "href" || name === "src") &&
    (typeof value !== "string" ||
      /[\x00-\x1f\x7f]|^\s*(?:javascript:|vbscript:|data:\s*text\/html)/i.test(
        value,
      ))
  )
    throw Error(name);
  return " " + name + '="' + escape(value) + '"';
}
export function jsx(
  tag: string | ((props: any) => SafeHtml),
  props: Record<string, unknown>,
  key?: unknown,
): SafeHtml {
  const prototype = Object.getPrototypeOf(props);
  if (prototype !== Object.prototype && prototype !== null)
    throw Error("Invalid props prototype");
  if (key !== undefined || Object.hasOwn(props, "key")) throw Error("key");
  if (typeof tag === "function") {
    for (const name of Object.getOwnPropertyNames(props))
      if (
        /^(on|(?:style|dangerouslySetInnerHTML|srcdoc|className|htmlFor|__proto__|constructor|prototype)$)/i.test(
          name,
        )
      )
        throw Error(name);
    return tag(props);
  }
  if (!validTag(tag)) throw Error("Invalid tag " + tag);
  const empty = voidTags.some((t) => t === tag);
  const hasChildren = Object.hasOwn(props, "children");
  if ((empty || tag === "script") && hasChildren)
    throw Error("Unexpected children");
  if (
    tag === "script" &&
    (!Object.hasOwn(props, "type") ||
      props.type !== "module" ||
      !Object.hasOwn(props, "src") ||
      !localScript(props.src))
  )
    throw Error("External module required");
  let out = "<" + tag;
  for (const name of Object.getOwnPropertyNames(props))
    if (name !== "children") out += attribute(tag, name, props[name]);
  if (empty) return raw(out + ">");
  if (!hasChildren && svgTags.some((t) => t === tag)) return raw(out + "/>");
  return raw(
    out +
      ">" +
      (hasChildren ? render(props.children as Child) : "") +
      "</" +
      tag +
      ">",
  );
}
export const jsxs = jsx,
  jsxDEV = jsx;
