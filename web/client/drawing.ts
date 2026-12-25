// All geometry is in paper coordinates. Phone and wide compositions share the same drawing tools.
export type Flower = {
  id: string;
  name: string;
  kind: number;
  first: number;
  last: number | null;
  quiet: boolean;
};
export function flowerKind(name: string, id: string) {
  const lower = name.toLowerCase();
  const kind = [
    "claude",
    "cursor",
    "chatgpt",
    "gemini",
    "opencode",
    "codex",
  ].findIndex((key) => lower.includes(key));
  if (kind !== -1) return kind;
  let hash = 0;
  for (let i = 0; i < id.length; i++)
    hash = (31 * hash + id.charCodeAt(i)) >>> 0;
  return hash % 6;
}
type Slot = [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  [number, number, number, number, number?][],
];
// Separate plates keep the lettering crisp, even when the illustration is scaled.

const ink = "#191a18",
  white = "#fffbed",
  red = "#ff5935",
  gold = "#ffcf20",
  pink = "#ff91b9",
  blue = "#294de4",
  green = "#26734b",
  lime = "#99bb50";
const svg = <K extends keyof SVGElementTagNameMap>(
  p: SVGElement,
  tag: K,
  a: Record<string, string | number> = {},
) => {
  const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(a)) node.setAttribute(k, String(v));
  p.append(node);
  return node;
};
const group = (p: SVGElement, transform = "", cls = "") =>
  svg(p, "g", { transform, class: cls });
const move = (x: number, y: number, s = 1, r = 0) =>
  `translate(${x} ${y}) rotate(${r}) scale(${s})`;
const dot = (p: SVGElement, x: number, y: number, r: number, fill = ink) =>
  svg(p, "circle", { cx: x, cy: y, r, fill });
const oval = (
  p: SVGElement,
  x: number,
  y: number,
  rx: number,
  ry: number,
  fill = ink,
  r = 0,
) =>
  svg(p, "ellipse", {
    cx: x,
    cy: y,
    rx,
    ry,
    fill,
    transform: `rotate(${r} ${x} ${y})`,
  });
const shape = (p: SVGElement, d: string, fill = ink, stroke = "none", w = 1) =>
  svg(p, "path", { d, fill, stroke, "stroke-width": w });
const line = (p: SVGElement, d: string, w = 1.5, color = ink) =>
  shape(p, d, "none", color, w);
const repeat = (n: number, f: (i: number) => void) => {
  for (let i = 0; i < n; i++) f(i);
};
const radial = (
  p: SVGElement,
  n: number,
  a: number,
  fn: (g: SVGGElement, i: number) => void,
) => repeat(n, (i) => fn(group(p, `rotate(${(i * 360) / n + a})`), i));
const use = (p: SVGElement, id: string, x: number, y: number, s = 1, r = 0) =>
  svg(p, "use", { href: `#${id}`, transform: move(x, y, s, r) });
function plates(p: SVGElement) {
  const defs = svg(p, "defs");
  const leaf = svg(defs, "g", { id: "blade" });
  shape(leaf, "M0 0C-22-26-19-66 9-94C16-71 39-29 0 0Z", "currentColor");
  shape(leaf, "M0 0Q-6-30 9-94C16-71 39-29 0 0Z", ink).setAttribute(
    "opacity",
    ".12",
  );
  shape(leaf, "M-1 2Q-5-34 8-85Q-1-38 1 0Z", ink);
  repeat(10, (i) => {
    const y = -10 - i * 6,
      x = 1 - (y + 12) * 0.011 + i * i * 0.045;
    shape(
      leaf,
      `M${x} ${y}q${11 - i * 0.46} -8 ${14 - i * 0.45} ${-18 + i * 0.5}q-4 9 ${-14 + i * 0.45} ${19.4 - i * 0.5}`,
      white,
    ).setAttribute("opacity", ".85");
  });
  const twig = svg(defs, "g", { id: "twig" });
  shape(twig, "M-1 0Q-12-62 18-99Q-9-61 1 0");
  repeat(5, (i) => {
    const x = (i - 1) ** 2 * 0.9 - 3,
      y = -12 - i * 14;
    shape(
      twig,
      `M${x} ${y}q-21-6 -22-27q17 5 22 27M${x} ${y - 4}q7-19 27-20q-7 16-27 20`,
    );
  });
  oval(twig, 19, -99, 5, 12, ink, 27);
  const plug = svg(defs, "g", { id: "plug" });
  line(plug, "M-6-23v-12M6-23v-12", 4.5);
  shape(plug, "M-3 1v-6Q-13-5-13-15v-10h26v10Q13-5 3-5v6Z", blue, ink, 3.4);
  line(plug, "M-14-25h28", 5);
  line(plug, "M-7-18h13M-6-14h9", 1.7, white);
  for (let k = 0; k < 6; k++) flower(svg(defs, "g", { id: "bloom" + k }), k);
}
function flower(p: SVGElement, k: number) {
  const palette: [string, string, number, string][] = [
    [red, "#cb351d", 8, gold],
    [blue, "#1532a9", 6, white],
    [pink, "#d64170", 13, ink],
    [gold, "#ed9012", 19, ink],
    ["#a9afe2", "#656aaa", 5, "#fff6da"],
    ["#f88a42", "#e24727", 9, white],
  ];
  const [color, shade, num, center] = palette[k];
  const d = [
    "M-8-12C-14-24-30-42-18-54Q-12-61-6-57Q4-65 12-57C30-55 24-29 8-12Z",
    "M-9-10C-28-22-39-42-22-54C-7-65 19-62 26-48C34-33 23-19 8-10Z",
    "M-7-12C-13-25-20-54-7-59Q1-65 10-56C18-45 10-28 6-13Z",
    "M-4-16Q-16-39-5-53L0-63Q17-45 5-17Z",
    "M-10-6Q-44-29-22-52Q-12-62 0-52Q17-62 26-49Q40-29 10-6Z",
    "M-7-15C-24-33-24-53-9-58Q10-67 17-51Q23-32 7-15Z",
  ][k];
  radial(p, num, 180 / num, (g, i) =>
    shape(group(g, `scale(.95 ${0.86 + 0.05 * (i % 3)})`), d, shade),
  );
  radial(p, num, k === 1 ? 0 : 7, (g, i) => {
    const petal = group(g, `scale(1 ${0.98 + 0.025 * Math.sin(i * 6.8)})`);
    shape(petal, d, color);
    const wide = [17, 23, 10, 7, 23, 13][k];
    repeat(9, (j) => {
      const x = ((j - 4) * wide) / 4,
        y = -36 - 11 * Math.cos(j * 1.7 + i);
      shape(
        petal,
        `M${x * 0.28} -14Q${x * 0.81} -33 ${x} ${y}Q${x * 0.84 + 1.3} -31 ${x * 0.28 + 1.9} -14`,
        shade,
      );
    });
    if (k !== 3) {
      shape(petal, "M-8-52Q-12-45-10-38Q-15-46-8-52", white).setAttribute(
        "opacity",
        ".67",
      );
      dot(petal, -4, -50, 1, white);
    }
  });
  if (k === 2)
    radial(p, 13, -3, (g) => {
      shape(g, "M-3-16Q-14-33-3-43Q9-43 6-28L2-15", "#ffacc8");
      shape(g, "M-2-18L0-37L2-18", shade);
    });
  radial(p, k === 3 ? 42 : 30, 1, (g, i) => {
    line(g, `M0-19v-${i % 2 ? 7 : 10}`, 1, k === 1 ? white : ink);
    dot(g, 0, i % 2 ? -26 : -29, i % 2 ? 1 : 1.35, k === 1 ? white : ink);
  });
  dot(p, 0, 0, 24, center);
  if (k === 0) {
    radial(p, 12, 11, (g, i) =>
      shape(g, `M-2.2 1L-1.6 -${i % 2 ? 14 : 17}l3.5-.4L2.4 1Z`),
    );
    dot(p, 0, 0, 6);
  }
  if (k === 1) {
    shape(p, "M0-16L14-8V8L0 16L-14 8V-8Z");
    shape(p, "M-12-7L11-7L0 13V0Z", white);
    line(p, "M-12-7L0 0", 1.2, ink);
  }
  if (k === 2) {
    radial(p, 6, 0, (g) =>
      line(g, "M0-6L-6-2.5V8Q-13 6-13-1Q-13-6-8-9L0-13.5Q6-17 11-11", 2, white),
    );
  }
  if (k === 3) shape(p, "M0-18Q2-3 17 0Q3 3 0 18Q-3 3-17 0Q-3-3 0-18", white);
  if (k === 4) {
    shape(p, "M-12-13H12V13H-12Z");
    shape(p, "M-6-7H6V7H-6Z", center);
    shape(p, "M-6 0H6V7H-6Z", "#a9afe2");
  }
  if (k === 5) line(p, "M-12-8L-3 0L-12 8M1 8H12", 4);
}
const blade = (
  p: SVGElement,
  x: number,
  y: number,
  r: number,
  s = 1,
  c = green,
) => use(p, "blade", x, y, s, r).setAttribute("color", c);
function star(p: SVGElement, x: number, y: number, s: number, c = ink) {
  shape(
    group(p, move(x, y, s)),
    "M0-14Q1-2 10 0Q1 2 0 14Q-1 2-10 0Q-1-2 0-14",
    c,
  );
}
function butterfly(p: SVGElement, x: number, y: number, s: number) {
  const b = group(p, move(x, y, s, 18));
  for (const side of [-1, 1]) {
    const g = group(b, `scale(${side} 1)`);
    shape(g, "M0 5C6-8 20-24 31-18Q40-10 23 5C36 24 11 26 0 5Z", ink);
    shape(g, "M2 4Q19-22 30-16Q37-10 20 4Z", red);
    shape(g, "M3 6Q19 2 23 11Q24 20 15 17Q9 15 3 6", pink);
    line(g, "M1 2Q0-9 8-12M4 4L28-13M4 5L30-5", 1.1);
    dot(g, 8, -12, 1.5);
    dot(g, 26, -10, 2.2, white);
    dot(g, 18, 12, 2);
  }
  oval(b, 0, 5, 2.5, 9);
}
function cat(p: SVGElement, x: number, y: number, s: number, locked: boolean) {
  const a = group(p, move(x, y, s), "cat");
  const tail = group(a, "", "tail");
  line(
    tail,
    "M47-13C132 2 145-64 119-72C91-81 89-25 122-40C156-56 159-89 140-112",
    12,
  );
  use(tail, "plug", 141, -111, 1.04, -20);
  shape(
    a,
    "M-61-2C-93-7-77-64-56-70L-40-131H39L53-69C86-62 87-9 61-4Q8 5-61-2Z",
  );
  shape(a, "M-69-2Q-75-20-55-21L-24-19H51Q77-20 68-1Q6 8-69-2");
  line(
    a,
    "M-48-20Q-41-39-59-45M-47-16Q-55-12-51-5M-58-14Q-64-11-61-6M50-21Q45-36 59-43M52-15Q46-11 49-5M62-15Q57-12 59-6M-28-47L-25-20Q-39-19-34-4M-22-16Q-28-12-25-5M-14-15Q-19-10-16-5M0-4L1-53M29-48L25-20Q40-20 36-4M23-15Q17-11 20-4M13-14Q9-10 11-4",
    2.2,
    white,
  );
  repeat(7, (i) =>
    line(
      a,
      `M${-61 - i * 1.7} ${-53 + 3 * i}l4 -6M${41 - i * 2} ${-75 + i * 3}l3 -5`,
      0.85,
      "#a4a48f",
    ),
  );
  shape(a, "M-50-108Q-4-87 51-107L48-93Q-4-71-48-94Z", red);
  if (locked) {
    line(a, "M-9-82v-6a9 9 0 0 1 18 0v6", 5, gold);
    svg(a, "rect", {
      x: -16,
      y: -83,
      width: 32,
      height: 24,
      rx: 5,
      fill: gold,
    });
    dot(a, 0, -74, 4);
    line(a, "M0-74v8", 3);
  } else {
    dot(a, 0, -82, 13, gold);
    line(a, "M-11-83Q0-87 11-83M0-84v7", 1.8);
    dot(a, 0, -77, 3);
    dot(a, -5, -89, 2, white);
  }
  const h = group(a, "translate(0 -157) rotate(-5)");
  const head = group(h, "", "head");
  shape(
    head,
    "M-80-19Q-77-64-67-87Q-65-93-59-89L-21-61Q2-66 27-59L66-85Q73-90 74-82L81-22C106 48 61 64 1 64C-60 64-105 45-80-19Z",
  );
  shape(head, "M-68-46L-63-75L-43-55ZM47-54L66-71L69-43Z", "#ff9068");
  for (const side of [-1, 1]) {
    const g = group(head, `scale(${side} 1)`);
    repeat(6, (i) =>
      shape(g, `M${49 + i * 3} ${-49 + i}l${3 - i} -8l${-1 + i} 9`, ink),
    );
    line(g, "M57 18L108 7M55 25L113 27M55 32L100 46", 2.6);
    line(g, "M57 18L85 12M55 25L86 26M55 32L81 40", 2.25, white);
    repeat(6, (i) =>
      line(g, `M${54 + i * 3} ${-22 + i * 2}l3 6`, 0.95, "#919082"),
    );
    const e = group(head, move(side * 33, 0, 1), "eyes");
    oval(e, 0, 0, 22.5, 29, white);
    const pupil = group(e, "", "pupil");
    oval(pupil, 1, -3.5, 11.8, 21);
    dot(pupil, -3, -14, 3.6, white);
    line(
      group(head, "", "closed"),
      `M${side * 17} 4q${side * 16} -21 ${side * 31} 0`,
      4,
      white,
    );
  }
  shape(head, "M-8 22Q0 20 8 22L0 29Z", pink);
  line(head, "M-16 32Q-9 41 0 29Q7 41 16 32", 2.8, white);
  const heart = group(a, "translate(80 -254)");
  shape(group(heart, "", "heart"), "M0 9C-30-5-7-22 0-10C9-24 28-4 0 9", red);
  a.setAttribute("role", "button");
  a.setAttribute("tabindex", "0");
  a.setAttribute("aria-label", "摸摸黑猫");
}
function ground(
  p: SVGElement,
  w: number,
  y: number,
  start: number,
  end: number,
  small: boolean,
) {
  const g = group(p, `translate(0 ${y})`);
  const n = small ? 74 : 180;
  repeat(n, (i) => {
    const x = start + ((end - start) * i) / n;
    const h = 1 + Math.sin(i * 73) ** 2 * (5 + 3 * Math.cos(i * 0.31));
    shape(g, `M${x} 0l${h * 0.9} -${h}l${1.6 - h * 0.9} ${h}`);
    if (i % 3 === 0) dot(g, x, -h - 4, 0.6 + (i % 5) * 0.15);
  });
  shape(
    g,
    `M${start - 12} 0Q${w * 0.4}-3 ${end + 12} 0Q${w * 0.55} 4 ${start - 12} 0`,
  );
  repeat(14, (i) => {
    const x = start + ((end - start) * i) / 15;
    const len = (end - start) * (0.015 + 0.05 * Math.sin(i * 134) ** 2);
    const z = 5 + Math.cos(i * 3.44) * 3;
    oval(g, x + len / 2, z + 2, len / 2, 0.6 + (i % 3) * 0.31);
  });
  oval(g, w / 2, 3, small ? 61 : 102, 3.4);
}
function bush(p: SVGElement, x: number, y: number, s: number, dir: number) {
  const g = group(p, `translate(${x} ${y}) scale(${s * dir} ${s})`);
  use(g, "twig", 0, 0, 0.77, -39);
  blade(g, 0, 0, -71, 0.56, lime);
  blade(g, 0, 0, 13, 0.74);
  blade(g, 0, 0, 49, 0.48, lime);
  line(g, "M-4 0Q-55-30-68-26M-4 0Q-41-51-34-75M-12-7Q-20-31-15-54", 1.4);
  dot(g, -68, -26, 4);
  dot(g, -34, -75, 5, red);
  dot(g, -15, -54, 4, gold);
}
function sprout(p: SVGElement, x: number, y: number, s: number) {
  const g = group(p, move(x, y, s));
  const v = group(g, "", "sprout");
  dot(v, 0, -54, 43, "#ffe89a");
  line(v, "M0 0Q-6-29 2-57", 3.8);
  blade(v, 0, -42, 33, 0.59, "#77b044");
  blade(v, -2, -27, -43, 0.52, green);
  star(v, -26, -77, 0.68, ink);
  star(v, 34, -39, 0.5);
  dot(v, 4, -113, 3.6, gold);
  shape(v, "M-20 0Q-5-17 21 0Z");
}
// Top of each stem, root, Bézier controls, then individual leaf impressions.
const wide: Slot[] = [
  [
    258,
    120,
    77,
    302,
    187,
    258,
    311,
    324,
    [
      [235, 226, -72, 0.82],
      [239, 263, 42, 0.75, 1],
      [269, 319, -57, 0.96],
      [289, 368, 31, 0.82],
      [299, 410, -36, 0.64, 1],
    ],
  ],
  [
    104,
    262,
    59,
    153,
    72,
    353,
    154,
    354,
    [
      [103, 346, -69, 0.65, 1],
      [126, 375, 31, 0.79],
      [147, 413, -49, 0.61],
    ],
  ],
  [
    396,
    194,
    56,
    365,
    436,
    296,
    350,
    324,
    [
      [417, 288, 46, 0.54, 1],
      [396, 328, -43, 0.69],
      [372, 387, 48, 0.71],
    ],
  ],
  [
    800,
    119,
    77,
    836,
    903,
    228,
    786,
    303,
    [
      [822, 209, 50, 0.82],
      [828, 246, -49, 0.84, 1],
      [817, 308, 47, 1.05],
      [806, 350, -34, 0.69],
      [812, 397, 41, 0.64, 1],
    ],
  ],
  [
    974,
    233,
    62,
    936,
    1020,
    302,
    909,
    340,
    [
      [975, 318, 54, 0.59, 1],
      [957, 342, -50, 0.73],
      [935, 383, 43, 0.97],
    ],
  ],
  [
    705,
    226,
    46,
    761,
    774,
    300,
    740,
    342,
    [
      [697, 329, 35, 0.55, 1],
      [716, 390, 27, 0.43],
    ],
  ],
];
const tall: Slot[] = [
  [
    66,
    126,
    50,
    79,
    111,
    249,
    91,
    319,
    [
      [47, 208, -56, 0.58],
      [50, 250, -52, 0.36, 1],
      [73, 395, -43, 0.52],
    ],
  ],
  [
    48,
    313,
    39,
    41,
    10,
    359,
    49,
    418,
    [
      [36, 373, -39, 0.43, 1],
      [42, 411, 30, 0.42],
    ],
  ],
  [
    190,
    79,
    43,
    112,
    119,
    200,
    127,
    333,
    [
      [142, 160, 25, 0.46, 1],
      [124, 222, -33, 0.54],
      [120, 268, 35, 0.54],
      [122, 333, 25, 0.43, 1],
    ],
  ],
  [
    316,
    126,
    50,
    299,
    246,
    280,
    294,
    357,
    [
      [331, 208, 55, 0.54, 1],
      [324, 255, -47, 0.52],
      [292, 370, -25, 0.47, 1],
    ],
  ],
  [
    340,
    302,
    39,
    350,
    375,
    363,
    319,
    413,
    [
      [351, 366, 31, 0.47],
      [343, 407, -45, 0.48],
    ],
  ],
  [
    213,
    221,
    36,
    304,
    249,
    283,
    306,
    357,
    [
      [245, 287, -52, 0.47],
      [258, 329, -43, 0.38, 1],
    ],
  ],
];
export function draw(
  p: SVGElement,
  small: boolean,
  rows: Flower[],
  pair: boolean,
  guest: boolean,
  born?: string,
) {
  p.replaceChildren();
  p.classList.toggle("solo", !rows.length);
  plates(p);
  const w = small ? 390 : 1100,
    y = small ? 483 : 432,
    solo = !rows.length,
    scale = small ? 0.62 : 1;
  p.setAttribute(
    "viewBox",
    small ? (solo ? "0 124 390 388" : "0 0 390 508") : "0 0 1100 464",
  );
  const bg = group(p),
    bed = group(p),
    front = group(p),
    heads = group(p);
  const margin = small ? 24 : solo ? 166 : 33;
  ground(bg, w, y, margin, w - margin, small);
  if (solo) {
    const g = group(bg, move(w / 2, y, small ? 0.7 : 1));
    if (guest) {
      const r = small ? 211 : 242;
      if (small) {
        const crest = group(g, "translate(0 -156)");
        repeat(21, (i) => {
          const ray = group(crest, `rotate(${(i - 10) * 6})`);
          const h = i % 2 ? 13 : 27;
          shape(ray, `M-2 -225l2 -${h}l2 ${h}Z`);
          if (i % 2 === 0) dot(ray, 0, -262, 3, gold);
        });
      }
      line(
        g,
        `M-${r} 0V-156a${r} ${r} 0 0 1 ${r * 2} 0V0M-${r - 9} 0V-156a${r - 9} ${r - 9} 0 0 1 ${(r - 9) * 2} 0V0`,
        2.4,
      );
      for (const side of [-1, 1]) {
        const rail = group(g, `scale(${side} 1)`);
        repeat(small ? 2 : 4, (i) => {
          const x = r + 16 + i * 26;
          line(rail, `M${x} 0v-${108 - i * 7}`, 3);
          star(rail, x, -112 + i * 7, 0.75);
        });
        line(
          rail,
          `M${r} -82l${small ? 51 : 100} 24M${r} -40h${small ? 51 : 94}`,
          3,
        );
        use(rail, "twig", r, -103, 1.06, 3);
      }
    } else {
      const sun = group(g, move(0, small ? -235 : -201, small ? 1.06 : 1));
      dot(sun, 0, 0, 182, gold);
      if (small)
        repeat(17, (i) => {
          const ray = group(sun, `rotate(${(i - 8) * 8})`);
          shape(ray, `M-1.7 -193L0 -${i % 2 ? 208 : 220}L1.7 -193Z`, gold);
        });
      repeat(18, (i) => {
        const y = 12 + i * 9,
          x = Math.sqrt(182 ** 2 - y * y);
        line(sun, `M-${x} ${y}h${x * 2}`, 1 + i * 0.4, white);
      });
      line(
        g,
        small
          ? "M-130-9C-243-4-148-175-226-160C-277-150-249-54-216-94C-191-126-264-186-223-244"
          : "M-130-9C-264-4-143-139-260-112C-321-98-280-13-240-50C-212-78-264-163-228-218",
        5,
      );
      use(g, "plug", small ? -223 : -228, small ? -244 : -218, 1.12, 27);
    }
    butterfly(g, -34, guest ? -317 : -368, 1.05);
    star(g, 121, guest ? -271 : -332, 1.1, blue);
    if (!small || !guest) star(g, 154, -295, 0.62);
    star(g, -147, -247, 0.81, guest ? gold : ink);
    bush(g, -181, 0, 1.12, 1);
    if (!pair) bush(g, small ? 204 : 282, 0, small ? 0.84 : 1.15, -1);
    if (!small) {
      use(g, "twig", -303, 0, 1.03, -22);
      blade(g, -304, 0, -70, 0.85);
      if (!pair) blade(g, 310, 0, 36, 1.1, lime);
    }
  } else {
    const stars: [number, number, number, string?][] = small
      ? [
          [179, 168, 0.66],
          [346, 23, 0.52, red],
          [45, 21, 0.54, blue],
          [225, 287, 0.47, gold],
          [22, 225, 0.49],
          [20, 398, 0.45, blue],
        ]
      : [
          [110, 105, 0.98],
          [147, 81, 0.46, gold],
          [363, 80, 0.68, blue],
          [494, 218, 0.55],
          [651, 137, 1.05],
          [678, 115, 0.52, red],
          [907, 112, 0.65],
          [1044, 308, 0.75, blue],
          [182, 295, 0.63],
          [34, 205, 0.52, gold],
        ];
    stars.forEach((a) => star(bg, ...a));
    butterfly(
      bg,
      small ? (rows.length === 6 ? 166 : 207) : 551,
      small ? (rows.length === 6 ? 287 : 212) : 125,
      small ? 0.59 : 0.88,
    );
    if (small) {
      bush(bg, 76, y, 0.5, 1);
      bush(bg, 339, y, 0.45, -1);
      use(bg, "twig", 104, y, 0.6, -13);
    } else {
      bush(bg, 83, y, 0.9, 1);
      bush(bg, 998, y, 0.89, -1);
      bush(bg, 425, y, 0.7, -1);
      use(bg, "twig", 203, y, 0.84, -8);
      blade(bg, 203, y, -61, 0.6, lime);
      use(bg, "twig", 889, y, 0.77, 8);
      blade(bg, 889, y, -23, 0.63, lime);
    }
  }
  rows.forEach((c, i) => {
    const idx =
      rows.length === 2
        ? [0, 3][i]
        : rows.length === 3
          ? [0, 3, 1][i]
          : rows.length === 4
            ? [0, 1, 3, 4][i]
            : i;
    const slot = (small ? tall : wide)[idx];
    const [x, top, r, root, u, v, m, n, leaves]: Slot =
      small && idx === 3 && (pair || rows.length === 6)
        ? [
            316,
            126,
            50,
            338,
            216,
            293,
            333,
            344,
            [
              [0, 206, 51, 0.41, 1],
              [0, 240, 24, 0.39],
              [0, 334, -31, 0.44],
            ],
          ]
        : slot;
    const stem = group(bed, "", c.id === born ? "growing" : "");
    stem.dataset.client = c.id;
    const curve = line(
      stem,
      `M${x} ${top}C${u} ${v} ${m} ${n} ${root} ${y}`,
      small ? 2.7 : 3.8,
    );
    const length = curve.getTotalLength();
    for (const [, ly, angle, size, light] of leaves) {
      let lo = 0,
        hi = length;
      for (let t = 0; t < 12; t++) {
        const mid = (lo + hi) / 2;
        if (curve.getPointAtLength(mid).y < ly) lo = mid;
        else hi = mid;
      }
      const pt = curve.getPointAtLength(lo);
      blade(stem, pt.x, pt.y, angle, size, light ? lime : green);
    }
    const wrapper = group(heads, move(x, top));
    wrapper.dataset.client = c.id;
    const btn = group(
      wrapper,
      "",
      "flower" + (c.id === born ? " opening" : "") + (c.quiet ? " quiet" : ""),
    );
    btn.setAttribute("role", "button");
    btn.setAttribute("tabindex", "0");
    btn.setAttribute(
      "aria-label",
      `${c.name} · ${c.quiet ? "休眠" : "活跃"}，查看授权`,
    );
    dot(btn, 0, 0, r + 4, "transparent").setAttribute("class", "hit");
    const face = group(btn, "", "corolla");
    use(face, "bloom" + c.kind, 0, 0, r / 61, 0);
    const label = group(
      btn,
      `translate(0 ${-r - (small ? 17 : 22)})`,
      "caption",
    );
    const txt = svg(label, "text", {
      "text-anchor": "middle",
      x: 6,
      y: small ? 4.5 : 6,
      "font-size": small ? 14.7 : 18.5,
      fill: c.quiet ? "#53544d" : ink,
    });
    function fit() {
      txt.textContent = c.name;
      const limit = small ? 109 : 180;
      let span = txt.getComputedTextLength();
      if (span > limit) {
        const chars = Array.from(c.name);
        let lo = 0,
          hi = chars.length;
        while (lo + 1 < hi) {
          const mid = Math.floor((hi + lo) / 2);
          txt.textContent = chars.slice(0, mid).join("") + "…";
          if (txt.getComputedTextLength() > limit) hi = mid;
          else lo = mid;
        }
        txt.textContent = chars.slice(0, lo).join("") + "…";
        span = txt.getComputedTextLength();
      }
      const dx = 6 - span / 2 - (small ? 9 : 12);
      const offset = Math.max(-x - dx + 7, Math.min(0, w - x - span / 2 - 12));
      label.setAttribute(
        "transform",
        `translate(${offset} ${-r - (small ? 17 : 22)})`,
      );
      return dx;
    }
    const mark = dot(
      label,
      fit(),
      0,
      small ? 3 : 3.6,
      c.quiet ? white : "#258152",
    );
    if (!document.fonts.check("730 18px Bricolage"))
      void document.fonts.ready.then(() => {
        if (txt.isConnected) mark.setAttribute("cx", String(fit()));
      });
    if (c.quiet) {
      mark.setAttribute("stroke", "#63645b");
      mark.setAttribute("stroke-width", "1.5");
    }
  });
  if (pair)
    sprout(
      front,
      small ? (solo ? 343 : 314) : solo ? 797 : 754,
      y,
      small ? 0.73 : 1.07,
    );
  cat(
    front,
    w / 2 - (small ? 7 : 0),
    y,
    solo ? (small ? 0.82 : guest ? 1.07 : 1.2) : scale,
    guest,
  );
}
