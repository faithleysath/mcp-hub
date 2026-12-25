// All geometry is in paper coordinates. Phone and wide compositions share the same drawing tools.
export type Flower = {
  id: string;
  name: string;
  kind: number;
  first: number;
  last: number | null;
  quiet: boolean;
};
type Slot = [
  number,
  number,
  number,
  number,
  string,
  [number, number, number, number, string?][],
  [number, number, number],
];
export function drawing(svg: SVGSVGElement) {
  const ink = "#191a18",
    paper = "#fffbed",
    blue = "#294de4",
    orange = "#ff5935",
    pink = "#ff91b9",
    gold = "#ffcf20",
    green = "#399158",
    lime = "#acdb83";

  function node(
    p: SVGElement,
    tag: string,
    attr: Record<string, string | number> = {},
  ) {
    const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [k, v] of Object.entries(attr)) el.setAttribute(k, String(v));
    p.append(el);
    return el;
  }
  const group = (p: SVGElement, x = 0, y = 0, s = 1, r = 0, cls = "") =>
    node(p, "g", {
      transform: `translate(${x} ${y}) rotate(${r}) scale(${s})`,
      class: cls,
    });
  const shape = (
    p: SVGElement,
    d: string,
    fill = ink,
    stroke = "none",
    w = 0,
  ) => node(p, "path", { d, fill, stroke, "stroke-width": w });
  const line = (p: SVGElement, d: string, w = 3, c = ink) =>
    shape(p, d, "none", c, w);
  const dot = (
    p: SVGElement,
    cx: number,
    cy: number,
    r: number,
    fill = ink,
    ry = r,
  ) => node(p, "ellipse", { cx, cy, rx: r, ry, fill });
  function star(
    p: SVGElement,
    x: number,
    y: number,
    s: number,
    color = ink,
    r = 0,
  ) {
    const g = group(p, x, y, s, r);
    shape(
      group(g, 0, 0, 1, 0, "twinkle"),
      "M0 -26Q3 -3 19 0Q3 3 0 26Q-3 3-19 0Q-3-4 0-26",
      color,
    );
  }
  function leaf(
    p: SVGElement,
    x: number,
    y: number,
    r: number,
    s = 1,
    color = green,
  ) {
    const g = group(p, x, y, s, r);
    shape(g, "M0 0Q-39 -30 -4 -84Q36 -55 0 0", color);
    line(g, "M0 1Q-8 -24 -4 -58", 2.5);
  }
  function plug(
    p: SVGElement,
    x: number,
    y: number,
    s: number,
    r: number,
    color = blue,
  ) {
    const g = group(p, x, y, s, r);
    line(g, "M-13 49V76M13 49V76", 9);
    node(g, "rect", { x: -13, y: -9, width: 26, height: 23, rx: 5, fill: ink });
    node(g, "rect", { x: -28, y: 4, width: 56, height: 54, rx: 10, fill: ink });
    node(g, "rect", {
      x: -23,
      y: 10,
      width: 46,
      height: 33,
      rx: 6,
      fill: color,
    });
    line(g, "M-10 19V33M0 19V33M10 19V33", 2.8, paper);
  }
  function cat(
    p: SVGElement,
    x: number,
    y: number,
    s: number,
    small: boolean,
    guest: boolean,
  ) {
    const g = group(p, x, y, s, 0, "keeper");
    const tail = group(g, small ? 84 : 76, -38, small ? 0.68 : 1, 0);
    const curl = group(tail, 0, 0, 1, 0, "tail");
    line(
      curl,
      "M0 0C94 27 180 -20 152 -100C130 -160 63 -127 81 -89C101 -46 186 -119 151 -196Q143 -213 117 -229",
      21,
    );
    plug(curl, 117, -229, 0.87, 126);
    line(curl, "M52 -288L49 -304M36 -278L22 -293M27 -258L11 -260", 4.4, blue);
    const body = group(g, 0, 0, 1, 0, "cat");
    Object.entries({
      role: "button",
      "aria-label": "逗逗黑猫",
      tabindex: 0,
    }).forEach(([a, v]) => body.setAttribute(a, String(v)));
    node(body, "rect", {
      x: -110,
      y: -284,
      width: 220,
      height: 290,
      rx: 80,
      fill: "transparent",
    });
    shape(
      body,
      "M-65 -151Q-61 -121 -83 -86C-120 -65 -123 -9 -96 -8Q-81 -6 -62 -8Q-66 3 -46 3L-14 3Q-2 3 -2 -7Q-2 4 16 4H48Q65 4 61 -7Q115 4 109 -39Q106 -65 80 -85Q62 -117 63 -158Z",
    );
    line(
      body,
      "M-55 -72Q-51 -36 -56 -25Q-70 -23 -69 -9M-2 -57L-2 -8M52 -70Q45 -39 51 -26Q64 -25 66 -10M-43 1Q-45 -8 -39 -12M-29 1Q-30 -7 -26 -10M26 1Q24 -8 29 -11M41 1Q39 -8 45 -10",
      2.6,
      paper,
    );
    line(body, "M-64 -133Q-8 -99 62 -133", 17, orange);
    const bell = group(body, -5, -105, 1, -8);
    dot(bell, 0, 0, 18, gold).setAttribute("stroke", ink);
    line(bell, "M-16 3Q0 -1 16 3M0 2V11", 2.8);
    dot(bell, 0, 11, 3.5);
    const head = group(body, -6, -206, 1.03, -6);
    const face = group(head, 0, 0, 1, 0, "face");
    face.append(
      document
        .querySelector<HTMLTemplateElement>("#head")!
        .content.querySelector("g")!
        .cloneNode(true),
    );
    const heart = group(head, 103, -107, 1, 20);
    shape(
      group(heart, 0, 0, 1, 0, "heart"),
      "M0 17C-50 -10 -10 -37 0 -12C11 -41 48 -10 0 17",
      orange,
    );
    if (guest) {
      const lock = group(body, 0, -31, 1, 5);
      line(lock, "M-13 0V-16A13 13 0 0 1 13 -16V0", 7, paper);
      node(lock, "rect", {
        x: -24,
        y: -6,
        width: 48,
        height: 37,
        rx: 8,
        fill: gold,
      });
      dot(lock, 0, 8, 5);
      line(lock, "M0 8V18", 4);
    }
  }
  const colors = [orange, blue, pink, gold, "#b19aee", green];
  function bloom(p: SVGElement, kind: number) {
    const petals = group(p, 0, 0, 1, 0, "petals");
    const n = [9, 6, 8, 13, 5, 7][kind];
    for (let i = 0; i < n; i++) {
      const a = (360 * i) / n + (i % 2 ? 1 : -1);
      const petal = group(petals, 0, 0, 1 + ((i % 3) - 1) * 0.025, a);
      if (kind === 2)
        shape(
          petal,
          "M0 0C-26 -30 -35 -78 -13 -79Q-6 -80 0 -72Q9 -83 19 -76C37 -62 19 -21 0 0",
          pink,
        );
      else if (kind === 3)
        shape(petal, "M0 -12Q-36 -46 1 -85Q34 -47 0 -12", gold);
      else if (kind === 4)
        shape(
          petal,
          "M0 0C-40 -18 -54 -73 -5 -74C46 -75 42 -19 0 0",
          colors[kind],
        );
      else dot(petal, 0, -42, [22, 33, 0, 0, 0, 27][kind], colors[kind], 39);
    }
    dot(
      p,
      0,
      0,
      kind === 3 ? 39 : 34,
      [gold, paper, gold, ink, paper, gold][kind],
    );
    const mark = group(p, 0, 0, 1, 0, "mark");
    if (kind === 0) {
      for (let i = 0; i < 12; i++)
        shape(group(mark, 0, 0, 1, 30 * i), "M-3 -2L-2 -22L3 -23L2 0Z");
      dot(mark, 0, 0, 6);
    } else if (kind === 1) {
      shape(mark, "M0 -24L21 -12V12L0 24L-21 12V-12Z");
      shape(mark, "M-17 -10L15 -10L0 17Z M2 18L17 -8V10Z", paper);
    } else if (kind === 2) {
      node(mark, "rect", {
        x: -23,
        y: -17,
        width: 46,
        height: 35,
        rx: 8,
        fill: ink,
      });
      line(mark, "M-13 -6L-6 1L-13 7M0 7H12", 3.5, paper);
    } else if (kind === 3) {
      shape(mark, "M0 -28Q3 -5 27 0Q4 4 0 28Q-4 5 -27 0Q-5 -4 0 -28", paper);
    } else if (kind === 4) {
      shape(mark, "M-16 -19H16V19H-16ZM-7 -10V10H7V-10Z");
      shape(mark, "M-7 -10H7V3H-7Z", "#aeada6");
    } else {
      line(mark, "M-18 -15L-7 16L1 -5L9 16L19 -15", 6);
    }
  }
  // [head x/y, size, lean, cable, leaves, label x/y, label tilt]
  const wide: Slot[] = [
    [
      111,
      154,
      1.07,
      -12,
      "M176 400C176 317 85 275 111 154",
      [
        [142, 306, -55, 1],
        [126, 279, 38, 0.89],
        [168, 355, 35, 0.73, lime],
      ],
      [114, 38, -6],
    ],
    [
      277,
      261,
      0.86,
      10,
      "M248 404Q237 317 277 261",
      [
        [247, 365, 65, 0.85],
        [246, 382, -36, 0.64, lime],
      ],
      [270, 165, 5],
    ],
    [
      405,
      127,
      0.96,
      10,
      "M357 391C432 307 336 231 405 127",
      [
        [379, 264, -42, 0.88],
        [380, 294, 45, 1.12],
        [385, 347, 71, 0.7, lime],
      ],
      [403, 21, 6],
    ],
    [
      923,
      143,
      1.12,
      9,
      "M953 399C896 324 949 257 923 143",
      [
        [933, 283, 48, 1.02],
        [928, 316, -51, 1.15],
        [933, 354, 55, 0.76, lime],
      ],
      [921, 24, 6],
    ],
    [
      1094,
      262,
      0.85,
      32,
      "M1022 400C1023 282 1041 215 1094 262",
      [
        [1030, 310, -40, 0.78],
        [1023, 365, 58, 0.92],
      ],
      [1101, 171, -5],
    ],
    [
      594,
      95,
      0.69,
      -7,
      "M568 391C577 215 616 221 594 95",
      [[598, 172, -52, 0.68]],
      [596, 17, 3],
    ],
  ];
  const phone: Slot[] = [
    [
      58,
      100,
      0.58,
      -11,
      "M119 389C29 294 -17 212 58 100",
      [
        [25, 165, 58, 0.48],
        [55, 312, -28, 0.5],
      ],
      [61, 32, -5],
    ],
    [
      83,
      247,
      0.57,
      9,
      "M122 391Q124 327 83 247",
      [
        [112, 317, 30, 0.65],
        [121, 358, -52, 0.65, lime],
      ],
      [88, 184, 5],
    ],
    [
      193,
      76,
      0.55,
      7,
      "M170 376C165 206 114 204 193 76",
      [
        [150, 174, -33, 0.73],
        [158, 254, -49, 0.54, lime],
      ],
      [192, 14, 5],
    ],
    [
      329,
      103,
      0.59,
      10,
      "M313 390C302 324 423 229 329 103",
      [
        [363, 171, -58, 0.46],
        [333, 314, 31, 0.54],
      ],
      [324, 32, 5],
    ],
    [
      310,
      245,
      0.57,
      29,
      "M300 390Q263 200 310 245",
      [[283, 312, 58, 0.55]],
      [304, 184, -5],
    ],
    [202, 203, 0.49, -9, "M181 376Q178 230 202 203", [], [205, 145, 3]],
  ];
  function plant(
    p: SVGElement,
    slot: number,
    data: Flower,
    mobile: boolean,
    newborn: boolean,
  ) {
    const [x, y, s, r, d, leaves, [tx, ty, tr]] = (mobile ? phone : wide)[slot];
    const { kind, name, id, quiet } = data;
    const root = group(
      p,
      0,
      0,
      1,
      0,
      `plant${quiet ? " quiet" : ""}${newborn ? " newborn" : ""}`,
    );
    root.dataset.id = id;
    root.dataset.slot = String(slot);
    const branch = group(root, 0, 0, 1, 0, "branch");
    line(branch, d, mobile ? 2.8 : 4.3);
    for (const args of leaves) leaf(branch, ...args);
    if (!quiet) {
      const spark = line(branch, d, mobile ? 3.1 : 4.9, gold);
      spark.setAttribute("pathLength", "100");
      spark.setAttribute("class", "current");
    }
    const button = group(root, 0, 0, 1, 0, "flower");
    Object.entries({
      role: "button",
      tabindex: 0,
      "aria-label": `${name}，查看授权`,
      "aria-haspopup": "dialog",
    }).forEach(([a, v]) => button.setAttribute(a, String(v)));
    const label = group(button, tx, ty, 1, tr, "label");
    node(label, "rect", {
      x: mobile ? -52 : -65,
      y: -20,
      width: mobile ? 104 : 130,
      height: 44,
      fill: "transparent",
    });
    const title = node(label, "text", {
      "text-anchor": "middle",
      y: 6,
    }) as SVGTextElement;
    title.textContent = name;
    const width = mobile ? 108 : 148;
    if (title.getComputedTextLength() > width) {
      const chars = Array.from(name).slice(0, 14);
      do {
        chars.pop();
        title.textContent = chars.join("") + "…";
      } while (chars.length && title.getComputedTextLength() > width);
    }
    const crown = group(button, x, y, s, r, "crown");
    const sway = group(crown, 0, 0, 1, 0, "sway");
    const open = group(sway, 0, 0, 1, 0, "open");
    dot(open, 0, 0, 84, "transparent");
    bloom(open, kind);
    if (!mobile && !quiet && slot !== 5) {
      const glint = group(
        crown,
        slot === 3 ? 72 : -73,
        -56,
        0.86,
        slot === 3 ? 47 : -53,
      );
      line(glint, "M0 0L1 -15M-11 0L-16 -9M12 3L20 -8", 3.7);
    }
    if (quiet) {
      const z = group(crown, 29, -76, 0.84, -40, "doze");
      line(z, "M0 0H12L0 13H13M18 -16H27L18 -7H27", 2.9);
    }
    star(group(root, 0, 0, 1, 0, "flash"), x - 40, y + 20, 0.8, gold);
    star(root.querySelector<SVGElement>(".flash")!, x + 56, y - 38, 0.62, blue);
  }
  function seedling(p: SVGElement, mobile: boolean, slot: number) {
    const [cx, cy] = (mobile ? phone : wide)[slot];
    const bed = group(p, cx, cy + (mobile ? 31 : 35), mobile ? 0.58 : 0.82);
    const g = group(bed, 0, 0, 1, 0, "shoot");
    const sprig = group(g, 0, 0, 1, 0, "sprig");
    dot(sprig, 0, -58, 49, "#ffdf57").setAttribute("class", "light");
    line(sprig, "M0 0Q8 -49 -18 -71M1 -27Q2 -59 23 -79", 4);
    leaf(sprig, -3, -45, -53, 0.88);
    leaf(sprig, 3, -51, 39, 0.98, lime);
    star(sprig, -64, -95, 0.5, gold);
    star(sprig, 76, -73, 0.57, gold);
    star(sprig, -42, -25, 0.31);
    line(g, "M-42 4Q0 -4 38 2M-14 12L14 10", 3);
  }
  function ground(p: SVGElement, mobile: boolean, sparse: boolean) {
    const g = group(p);
    if (mobile) {
      line(
        g,
        "M14 397Q85 387 137 396M48 406L88 406M212 398Q290 382 377 394M324 402L356 402M126 420Q178 415 243 420",
        2.4,
      );
      line(
        g,
        "M117 389C45 420 12 362 38 349Q62 339 60 366T80 384M267 390Q376 406 374 355Q372 333 354 342",
        3,
      );
      if (!sparse) plug(g, 79, 384, 0.34, -94, orange);
      plug(g, 354, 342, 0.32, 40);
      leaf(g, 39, 391, -32, 0.57);
      leaf(g, 41, 392, 25, 0.48, lime);
      leaf(g, 340, 391, 48, 0.58);
      leaf(g, 339, 390, -24, 0.4, lime);
      star(g, 17, 258, 0.43);
      star(g, 263, 111, 0.42, orange);
      star(g, 141, 77, 0.35);
      star(g, 379, 263, 0.36, blue);
      dot(g, 27, 309, 3, pink);
      dot(g, 269, 145, 3.6, gold);
      dot(g, 93, 153, 2.3, blue);
    } else {
      line(
        g,
        "M24 406Q164 391 300 405M44 418L102 418M213 421L254 420M334 395Q423 390 498 400M347 407L397 407M472 417Q603 410 716 417M552 431H632M697 402Q796 396 859 403M880 408Q1024 391 1176 403M1007 416L1087 413M1144 416H1163",
        3.4,
      );
      line(
        g,
        "M47 363C86 423 218 407 271 399C339 388 340 332 306 338C265 347 284 410 440 389",
        5.4,
      );
      plug(g, 438, 389, 0.59, -100, orange);
      line(
        g,
        "M844 380C884 406 1008 374 1102 392Q1176 407 1161 357Q1150 328 1125 358",
        5.3,
      );
      if (!sparse) plug(g, 844, 380, 0.59, 117);
      for (const [x, y, a, s] of [
        [69, 400, -42, 0.92],
        [204, 397, -7, 0.54],
        [403, 393, -6, 0.61],
        [881, 399, -10, 0.77],
        [1113, 397, 18, 0.7],
      ]) {
        leaf(g, x, y, a, s);
        leaf(g, x + 1, y, a + 55, 0.73 * s, lime);
      }
      for (const [x, y, s, c] of [
        [32, 286, 0.75, blue],
        [230, 99, 0.78],
        [250, 83, 0.36],
        [sparse ? 400 : 488, 233, 0.66, orange],
        [sparse ? 875 : 756, 82, 0.85],
        [sparse ? 900 : 781, 65, 0.36],
        [sparse ? 930 : 835, 298, 0.48, pink],
        [1048, 107, 0.52, blue],
        [1170, 188, 0.62, gold],
      ] as const)
        star(g, x, y, s, c, 6);
      for (const [x, y, r, c] of [
        [45, 78, 4, gold],
        [200, 234, 5, pink],
        [307, 71, 6, blue],
        [443, 285, 4, gold],
        [529, 96, 6, gold],
        [843, 206, 5, orange],
        [871, 236, 4, blue],
        [1155, 115, 6, pink],
        [1184, 301, 3, ink],
      ] as const)
        dot(g, x, y, r, c);
      line(
        g,
        "M12 379L8 366M22 376L27 352M490 391L484 372M498 388L500 378M983 372L979 362M992 372L1000 354M1190 378L1196 366",
        3.2,
      );
    }
    if (sparse) {
      for (const [x, y, s] of mobile
        ? [[73, 394, 0.54]]
        : [
            [219, 396, 1.4],
            [970, 397, 1.25],
            [341, 391, 0.74],
          ]) {
        leaf(g, x, y, -31, s);
        leaf(g, x, y, 19, s * 1.25, lime);
        leaf(g, x, y, 56, s * 0.77);
      }
    }
  }
  function butterfly(p: SVGElement, mobile: boolean, sparse: boolean) {
    const g = group(
      p,
      mobile ? (sparse ? 170 : 203) : sparse ? 577 : 622,
      mobile ? (sparse ? 116 : 200) : sparse ? 54 : 86,
      mobile ? 0.53 : 1,
      -12,
    );
    line(g, "M22 -2C80 -9 78 35 55 28C34 18 70 -12 110 8", 2).setAttribute(
      "stroke-dasharray",
      "4 7",
    );
    const fly = group(g, 0, 0, 1, 0, "fly");
    shape(fly, "M0 2C-43 -39 -43 7 -22 6C-39 24 -6 29 0 2", orange);
    shape(fly, "M0 2C35 -41 43 3 22 5C44 24 8 30 0 2", pink);
    line(fly, "M-6 -14Q0 -10 0 10M0 -5L6 -14", 3.3);
  }
  function draw(
    items: Flower[],
    mobile: boolean,
    waiting: boolean,
    guest: boolean,
    born?: string,
  ) {
    svg.replaceChildren();
    svg.setAttribute("viewBox", mobile ? "0 0 390 446" : "0 0 1200 460");
    const sparse = !items.some(Boolean);
    ground(svg, mobile, sparse);
    items.forEach((data, i) => {
      if (data) plant(svg, i, data, mobile, data.id === born);
    });
    if (waiting) seedling(svg, mobile, sparse ? 0 : 5);
    if (!items[5] && (!waiting || sparse)) butterfly(svg, mobile, sparse);
    cat(
      svg,
      mobile ? (sparse ? 169 : 183) : 601,
      mobile ? 414 : 410,
      mobile ? (sparse ? 0.74 : 0.51) : sparse ? 1.02 : 0.84,
      mobile,
      guest,
    );
  }
  return { draw, bloom };
}
