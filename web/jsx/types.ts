export const voidTags = [
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
] as const;
export const htmlTags = [
  "html",
  "head",
  "title",
  "script",
  "noscript",
  "body",
  "main",
  "header",
  "footer",
  "nav",
  "section",
  "aside",
  "search",
  "dialog",
  "details",
  "summary",
  "template",
  "div",
  "span",
  "a",
  "button",
  "h1",
  "h2",
  "p",
  "i",
  "em",
  "b",
  "bdi",
  "small",
  "strong",
  "time",
  "code",
  "ul",
  "li",
  "dl",
  "dt",
  "dd",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
] as const;
export const svgTags = [
  "svg",
  "path",
  "circle",
  "ellipse",
  "rect",
  "g",
  "defs",
  "use",
] as const;
export const booleans = [
  "hidden",
  "disabled",
  "open",
  "required",
  "checked",
  "readonly",
  "multiple",
  "autofocus",
] as const;
export const ariaValues = {
  "aria-hidden": ["true", "false"],
  "aria-busy": ["true", "false"],
  "aria-expanded": ["true", "false"],
  "aria-current": ["page", "true", "false"],
  "aria-live": ["polite", "off", "assertive"],
} as const;
const ariaText = [
  "aria-label",
  "aria-labelledby",
  "aria-describedby",
  "aria-haspopup",
  "aria-controls",
  "aria-keyshortcuts",
] as const;
const aria = [...ariaText, ...Object.keys(ariaValues)];
export const geometry = [
  "width",
  "height",
  "x",
  "y",
  "cx",
  "cy",
  "rx",
  "ry",
  "r",
  "pathLength",
  "stroke-width",
] as const;
export const svgAttrs = [
  "viewBox",
  "transform",
  "fill",
  "stroke",
  "stroke-linejoin",
  "stroke-linecap",
  "stroke-dasharray",
  "d",
] as const;
export const common = [
  "id",
  "class",
  "title",
  "role",
  "lang",
  "dir",
  "tabindex",
] as const;
export const attributes = {
  a: ["href"],
  link: ["rel", "as", "href", "crossorigin", "type"],
  script: ["src", "type", "blocking"],
  img: ["src", "alt", "fetchpriority", "width", "height", "crossorigin"],
  input: ["type", "placeholder", "value"],
  button: ["type", "value"],
  meta: ["charset", "name", "content"],
  th: ["scope"],
  use: ["href"],
  source: ["src", "type"],
  track: ["src"],
  embed: ["src"],
  area: ["href"],
  base: ["href"],
} as const;
type Keys<T extends readonly string[]> = T[number];
type Tag = Keys<typeof htmlTags | typeof voidTags | typeof svgTags>;
type OptionalAttrs<T> = { [K in keyof T]?: T[K] | undefined };
type Props<K extends Tag> = OptionalAttrs<
  Record<Keys<typeof common>, string> &
    Record<Keys<typeof booleans>, boolean> &
    Record<`data-${string}`, string | number> &
    Record<Keys<typeof ariaText>, string>
> & {
  [A in keyof typeof ariaValues]?: Keys<(typeof ariaValues)[A]> | undefined;
} & (K extends Keys<typeof svgTags>
    ? OptionalAttrs<
        Record<Keys<typeof geometry>, string | number> &
          Record<Keys<typeof svgAttrs>, string>
      >
    : {}) &
  (K extends keyof typeof attributes
    ? OptionalAttrs<
        Record<
          Exclude<Keys<(typeof attributes)[K]>, "width" | "height">,
          string
        >
      >
    : {}) &
  (K extends "script"
    ? { type: "module"; src: `/${string}` }
    : K extends "img"
      ? {
          src: string;
          alt: string;
          width?: string | number;
          height?: string | number;
          fetchpriority?: "high" | "low" | "auto" | undefined;
        }
      : K extends "a" | "link" | "use"
        ? { href: string }
        : {}) &
  (K extends "link" | "img"
    ? { crossorigin?: "" | "anonymous" | "use-credentials" }
    : {});
export type Elements<C> = {
  [K in Tag]: Props<K> & {
    children?: K extends Keys<typeof voidTags> | "script" ? never : C;
  };
};
const tags = new Set<string>([...htmlTags, ...voidTags, ...svgTags]);
export const validTag = (name: string) => tags.has(name);
export function validAttribute(tag: string, name: string) {
  const allowed: readonly string[] = Object.hasOwn(attributes, tag)
    ? attributes[tag as keyof typeof attributes]
    : [];
  return (
    /^[a-zA-Z][a-zA-Z0-9-]*$/.test(name) &&
    (/^data-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) ||
      [...common, ...aria, ...booleans, ...allowed].includes(name) ||
      (svgTags.some((t) => t === tag) &&
        [...geometry, ...svgAttrs].some((a) => a === name)))
  );
}
