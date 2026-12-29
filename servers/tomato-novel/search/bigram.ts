const HAN_RE = /\p{Script=Han}/u;
const WORD_RE = /[\p{L}\p{N}]/u;

function isHan(ch: string): boolean {
  return HAN_RE.test(ch);
}

function isWord(ch: string): boolean {
  return WORD_RE.test(ch) && !isHan(ch);
}

type Run = { type: "han" | "word"; chars: string[] };

function runsOf(text: string): Run[] {
  const normalized = text.normalize("NFKC").toLowerCase();
  const runs: Run[] = [];
  let cur: Run | null = null;
  for (const ch of normalized) {
    const t = isHan(ch) ? "han" : isWord(ch) ? "word" : null;
    if (!t) {
      cur = null;
      continue;
    }
    if (!cur || cur.type !== t) {
      cur = { type: t, chars: [] };
      runs.push(cur);
    }
    cur.chars.push(ch);
  }
  return runs;
}

export function tokenizeForIndex(text: string): string {
  const tokens: string[] = [];
  for (const run of runsOf(text)) {
    if (run.type === "word") tokens.push(run.chars.join(""));
    else if (run.chars.length === 1) tokens.push(run.chars[0]!);
    else
      for (let i = 0; i < run.chars.length - 1; i++)
        tokens.push(run.chars.slice(i,i+2).join(""));
  }
  return tokens.join(" ");
}

export function buildFtsQuery(
  query: string,
  opts: { allowSingleHan?: boolean; maxTerms?: number } = {},
): {
  match: string | null;
  terms: string[];
  singleHan: string[];
  truncated: boolean;
} {
  const clauses: string[] = [];
  const terms: string[] = [];
  const singleHan: string[] = [];
  const maxTerms = opts.maxTerms ?? 24;
  let count = 0;
  for (const run of runsOf(query)) {
    if (count >= maxTerms) break;
    if (run.type === "word") {
      const w = run.chars.join("").replaceAll('"', "").slice(0, 64);
      if (!w) continue;
      clauses.push(`"${w}"`);
      terms.push(w);
      count++;
      continue;
    }
    const s = run.chars.join("");
    if (s.length === 1) {
      if (opts.allowSingleHan) {
        clauses.push(`"${s}"*`);
        singleHan.push(s);
      }
      continue;
    }
    if (s.length === 2) {
      clauses.push(`"${s}"`);
      terms.push(s);
    } else {
      const bis: string[] = [];
      for (let i = 0; i < run.chars.length - 1; i++)
        bis.push(run.chars.slice(i,i+2).join(""));
      clauses.push(`"${bis.join(" ")}"`);
      terms.push(s);
    }
    count++;
  }
  return {
    match: clauses.length ? clauses.join(" AND ") : null,
    terms,
    singleHan,
    truncated: count >= maxTerms,
  };
}
