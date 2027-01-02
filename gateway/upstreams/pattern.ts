// Match sets of input positions, never backtrack through an upstream expression.
// Native RegExp only sees a single character class, escape or literal at a time.
export function matches(pattern: unknown, value: string, spend: () => void) {
  if (
    typeof pattern !== "string" ||
    pattern.length > 512 ||
    value.length > 4096
  )
    throw Error();
  const source = pattern;
  const chars = Array.from(value);
  type Step = (positions: Set<number>) => Set<number>;
  let i = 0;
  function expression(depth: number): {
    run: Step;
    repeatable: boolean;
    leading: string | undefined;
  } {
    if (depth > 12) throw Error();
    const branches: Step[][] = [[]];
    let unbounded = false;
    let separator: string | undefined;
    let prefix: RegExp | undefined;
    let prefixedLabel = false;
    let repeatedAtom: RegExp | undefined;
    let previousAtom: RegExp | undefined;
    while (i < source.length && source[i] !== ")") {
      const start = i;
      const c = source[i++]!;
      if (c === "|") {
        branches.push([]);
        continue;
      }
      let step: Step;
      let atom: RegExp | undefined;
      let leading: string | undefined;
      let repeatable = true;
      if (c === "(") {
        if (source.startsWith("?:", i)) i += 2;
        const group = expression(depth + 1);
        step = group.run;
        repeatable = group.repeatable;
        leading = group.leading;
        if (source[i++] !== ")") throw Error();
      } else if (c === "^" || c === "$") {
        const at = c === "^" ? 0 : chars.length;
        step = (positions) => new Set(positions.has(at) ? [at] : []);
      } else {
        if (c === "[") {
          while (i < source.length && source[i] !== "]")
            i += source[i] === "\\" ? 2 : 1;
          if (source[i++] !== "]") throw Error();
        } else if (c === "\\") {
          const escape = source[i++];
          if (!escape || /[1-9bBk]/.test(escape)) throw Error();
          if (escape === "x") i += 2;
          if (escape === "u") i += 4;
        } else if ("*+?{}]".includes(c)) throw Error();
        else if (source.codePointAt(start)! > 65535) i++;
        const matcher = new RegExp(source.slice(start, i), "u");
        atom = matcher;
        step = (positions) => {
          const out = new Set<number>();
          for (const p of positions) {
            spend();
            if (p < chars.length && matcher.test(chars[p]!)) out.add(p + 1);
          }
          return out;
        };
      }
      const quantifier = /^(?:[?*+]|\{(\d+)(,\d*)?\})/.exec(source.slice(i));
      const open =
        quantifier &&
        (quantifier[0] === "+" ||
          quantifier[0] === "*" ||
          quantifier[2] === ",");
      const branch = branches.at(-1)!;
      const literal = source.slice(start, i);
      if (!branch.length && !quantifier) prefix = atom;
      if (!quantifier && ["\\.", "-", "_", "/"].includes(literal)) {
        separator = literal.at(-1)!;
        prefixedLabel =
          branch.length === 2 &&
          prefix !== undefined &&
          previousAtom !== undefined &&
          !prefix.test(separator);
      }
      if (open && leading && previousAtom?.test(leading)) throw Error();
      previousAtom = open ? atom : undefined;
      if (open || !repeatable) unbounded = true;
      if (open && atom) repeatedAtom = atom;
      if (quantifier) {
        if (c === "^" || c === "$") throw Error();
        if (open && !repeatable) throw Error();
        const [q, n, tail] = quantifier;
        const min = n ? Number(n) : Number(q === "+");
        const max = n
          ? tail === undefined
            ? min
            : tail === ","
              ? Infinity
              : Number(tail.slice(1))
          : q === "?"
            ? 1
            : Infinity;
        if (min > max || min > 4096 || (max !== Infinity && max > 4096))
          throw Error();
        i += q.length;
        if (source[i] === "?") i++;
        const once = step;
        step = (positions) => {
          let active = positions;
          for (let k = 0; k < min && active.size; k++) {
            spend();
            active = once(active);
          }
          const out = new Set(active);
          for (let k = min; k < max && active.size; k++) {
            spend();
            active = once(active);
            for (const p of active) {
              spend();
              if (out.has(p)) active.delete(p);
              else out.add(p);
            }
          }
          return out;
        };
      }
      branch.push(step);
    }
    const run: Step = (positions) => {
      const out = new Set<number>();
      for (const branch of branches) {
        let active = positions;
        for (const step of branch) {
          spend();
          if (!active.size) break;
          active = step(active);
        }
        for (const p of active) {
          spend();
          out.add(p);
        }
      }
      return out;
    };
    // A trailing delimiter also permits one fixed atom before the repeated atom.
    const separated =
      (branches[0]!.length === 2 ||
        (prefixedLabel && branches[0]!.length === 3)) &&
      separator !== undefined &&
      repeatedAtom !== undefined &&
      !repeatedAtom.test(separator);
    return {
      run,
      leading:
        separated && repeatedAtom === previousAtom ? separator : undefined,
      repeatable: branches.length === 1 && (!unbounded || separated),
    };
  }
  const { run } = expression(0);
  if (i !== source.length) throw Error();
  return (
    run(new Set(Array.from({ length: chars.length + 1 }, (_, k) => k))).size > 0
  );
}
