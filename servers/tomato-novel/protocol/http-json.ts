export function parseBigIntJson(text: string): unknown {
  return JSON.parse(
    text.replace(
      /"(?:\\.|[^"\\])*"|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g,
      (tok, num) => {
        if (num && /^-?\d+$/.test(num) && !Number.isSafeInteger(Number(num)))
          return JSON.stringify(num);
        return tok;
      },
    ),
  );
}

export type CookieJar = Record<string, string>;

export function mergeSetCookieLines(
  jar: CookieJar,
  lines: string[],
): CookieJar {
  for (const line of lines) {
    const parts = line.split(";").map((s) => s.trim());
    const first = parts[0] ?? "";
    const eq = first.indexOf("=");
    if (eq < 1) continue;
    const name = first.slice(0, eq).trim();
    const val = first.slice(eq + 1).trim();
    if (!/^[A-Za-z0-9_.-]+$/.test(name)) continue;
    const maxAge0 =
      parts.some((p) => /^max-age=0$/i.test(p)) ||
      parts.some((p) => /^expires=.*1970/i.test(p));
    if (maxAge0 || val === "" || val === '""') delete jar[name];
    else jar[name] = val;
  }
  return jar;
}

export function mergeSetCookies(jar: CookieJar, headers: Headers): CookieJar {
  const list =
    typeof headers.getSetCookie === "function" ? headers.getSetCookie() : [];
  const fallback = headers.get("set-cookie");
  return mergeSetCookieLines(
    jar,
    list.length ? list : fallback ? [fallback] : [],
  );
}

export function jarToString(jar: CookieJar): string {
  return Object.entries(jar)
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
}

export function parseCookieInput(raw: string): CookieJar {
  if (raw.length < 20 || raw.length > 16384 || /[\r\n\0]/.test(raw))
    throw new Error("INVALID_COOKIE");
  const jar: CookieJar = {};
  for (const part of raw.split(";")) {
    const s = part.trim();
    if (!s) continue;
    const eq = s.indexOf("=");
    if (eq < 1) throw new Error("INVALID_COOKIE");
    const name = s.slice(0, eq).trim();
    const val = s.slice(eq + 1).trim();
    if (!/^[A-Za-z0-9_.-]+$/.test(name) || /[\r\n\0]/.test(val))
      throw new Error("INVALID_COOKIE");
    if (val) jar[name] = val;
  }
  if (Object.keys(jar).length === 0) throw new Error("INVALID_COOKIE");
  return jar;
}

export function hasSessionCookie(jar: CookieJar): boolean {
  return Boolean(jar.sessionid || jar.sessionid_ss || jar.sid_tt);
}
