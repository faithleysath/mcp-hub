import { canonical } from "./model";
const object = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
export function valid(schema: unknown, input: unknown) {
  let budget = 20000;
  function check(s: unknown, x: unknown, depth = 0): boolean {
    if (--budget < 0 || depth > 48) throw Error();
    if (typeof s === "boolean") return s;
    if (!object(s)) return false;
    const child = (schema: unknown, value = x) =>
      check(schema, value, depth + 1);
    if (
      [
        "pattern",
        "patternProperties",
        "unevaluatedProperties",
        "unevaluatedItems",
        "dependentSchemas",
        "dependentRequired",
        "contains",
        "propertyNames",
        "$dynamicRef",
      ].some((k) => k in s)
    )
      return false;
    if ("$ref" in s) {
      if (typeof s.$ref !== "string" || !s.$ref.startsWith("#/")) return false;
      let target = schema;
      for (const part of s.$ref.slice(2).split("/")) {
        const key = part.replaceAll("~1", "/").replaceAll("~0", "~");
        if (!object(target) || !Object.hasOwn(target, key)) return false;
        target = target[key];
      }
      if (!child(target)) return false;
    }
    const kind = x === null ? "null" : Array.isArray(x) ? "array" : typeof x;
    if (
      s.type !== undefined &&
      ![s.type]
        .flat()
        .some((t) => t === kind || (t === "integer" && Number.isInteger(x)))
    )
      return false;
    if ("const" in s && canonical(s.const) !== canonical(x)) return false;
    if (
      "enum" in s &&
      (!Array.isArray(s.enum) ||
        !s.enum.some((v) => canonical(v) === canonical(x)))
    )
      return false;
    for (const k of ["allOf", "anyOf", "oneOf"]) {
      const a = s[k];
      if (a === undefined) continue;
      if (!Array.isArray(a)) return false;
      const n = a.filter((v) => child(v)).length;
      if (k === "allOf" ? n !== a.length : k === "oneOf" ? n !== 1 : n === 0)
        return false;
    }
    if ("not" in s && child(s.not)) return false;
    if ("if" in s && !child((child(s.if) ? s.then : s.else) ?? true))
      return false;
    if (typeof x === "number")
      return (
        Number.isFinite(x) &&
        x >= Number(s.minimum ?? -Infinity) &&
        x <= Number(s.maximum ?? Infinity) &&
        x > Number(s.exclusiveMinimum ?? -Infinity) &&
        x < Number(s.exclusiveMaximum ?? Infinity) &&
        (!("multipleOf" in s) || Number.isInteger(x / Number(s.multipleOf)))
      );
    if (typeof x === "string")
      return (
        [...x].length >= Number(s.minLength ?? 0) &&
        [...x].length <= Number(s.maxLength ?? Infinity)
      );
    if (Array.isArray(x)) {
      const prefix = Array.isArray(s.prefixItems) ? s.prefixItems : [];
      return (
        x.length >= Number(s.minItems ?? 0) &&
        x.length <= Number(s.maxItems ?? Infinity) &&
        (!s.uniqueItems || new Set(x.map(canonical)).size === x.length) &&
        x.every((v, i) => child(prefix[i] ?? s.items ?? true, v))
      );
    }
    if (object(x)) {
      const props = s.properties ?? {},
        keys = Object.keys(x);
      return (
        object(props) &&
        keys.length >= Number(s.minProperties ?? 0) &&
        keys.length <= Number(s.maxProperties ?? Infinity) &&
        (s.required === undefined ||
          (Array.isArray(s.required) &&
            s.required.every(
              (k) => typeof k === "string" && Object.hasOwn(x, k),
            ))) &&
        keys.every((k) =>
          child(
            Object.hasOwn(props, k)
              ? props[k]
              : (s.additionalProperties ?? true),
            x[k],
          ),
        )
      );
    }
    return true;
  }
  try {
    return object(input) && check(schema, input);
  } catch {
    return false;
  }
}
