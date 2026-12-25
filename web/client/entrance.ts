import { $, all } from "./ui";
type Paint = (time: number) => void;
const one = <T extends SVGElement = SVGElement>(
  selector: string,
  root: ParentNode = document,
) => root.querySelector<T>(selector)!;
const set = (el: Element, name: string, value: number) =>
  el.setAttribute(name, String(value));
const tr = (el: Element, v: string) => el.setAttribute("transform", v);
const opacity = (el: Element, v: number) => set(el, "opacity", v);
const phase = (t: number, begin: number, duration: number) =>
  Math.min(1, Math.max(0, (t - begin) / duration));
const smooth = (p: number) => p * p * (3 - 2 * p);
const out = (p: number) => 1 - (1 - p) ** 3;
const bloom = (p: number) => 1 + 2.56 * (p - 1) ** 3 + 1.56 * (p - 1) ** 2;
const place = (el: Element) => {
  const base = el.getAttribute("transform") || "";
  return (extra: string) => tr(el, base + " " + extra);
};

export function stemStart(count: number, index: number) {
  const order = count > 4 ? [0, 3, 1, 4, 2, 5] : [0, 2, 1, 3];
  return 61 + order.filter((i) => i < count).indexOf(index) * 54;
}

function scenery(garden: SVGSVGElement, small: boolean, guest: boolean) {
  const lock = one("#lock"),
    bell = one(".bell");
  const effects: Paint[] = [];
  const horizon = one(".ground");
  const pivot = small ? 195 : 550;
  const ground = place(horizon);
  effects.push((t) => {
    const p = out(phase(t, 0, 310));
    ground(
      `translate(${pivot} 0) scale(${0.26 + 0.74 * p} 1) translate(${-pivot} 0)`,
    );
    opacity(horizon, phase(t, 0, 100));
  });
  // Art transforms are the local pivots. Add motion after each original transform.
  all(".bush, .solo-art > use, .background > use").forEach((el, i) => {
    const pose = place(el);
    effects.push((t) => {
      const p = phase(t, 12 + ((i * 31) % 105), 245);
      pose(`scale(${out(p)} ${bloom(p)})`);
    });
    all("use", el).forEach((leaf, j) => {
      const poseLeaf = place(leaf);
      effects.push((t) =>
        poseLeaf("scale(" + out(phase(t, 18 + j * 31 + i * 7, 210)) + ")"),
      );
    });
  });
  if (garden.querySelector(".sun")) {
    const pose = place(one(".sun"));
    effects.push((t) => {
      const p = phase(t, 12, 474),
        q = 1 - (1 - p) ** 2.4;
      pose(`translate(0 ${182 * (1 - q)}) scale(${q})`);
    });
    const cable = one(".cable"),
      plug = one("use", cable),
      wire = one<SVGPathElement>("path", cable);
    const length = wire.getTotalLength();
    set(wire, "stroke-dasharray", length);
    effects.push((t) => {
      const p = smooth(phase(t, 65, 360));
      set(wire, "stroke-dashoffset", (1 - p) * length);
      const pt = wire.getPointAtLength(p * length);
      const q = phase(t, 80, 375);
      tr(
        plug,
        `translate(${pt.x} ${pt.y}) rotate(${27 - 34 * (1 - q) * Math.sin(q * 7)}) scale(${1.12 * out(q)})`,
      );
    });
  }
  if (guest) {
    const arch = one(".arch"),
      railNodes = all(".rail"),
      rails = railNodes.map(place);
    const shackle = lock.firstElementChild!;
    effects.push((t) => {
      const p = phase(t, 5, 375);
      opacity(arch, smooth(phase(t, 5, 190)));
      tr(arch, `translate(0 ${-22 * (1 - bloom(p))})`);
      const q = phase(t, 80, 310);
      rails.forEach((pose) => pose(`translate(${39 * (1 - bloom(q))} 0)`));
      rails.forEach((_, i) => opacity(railNodes[i], smooth(phase(t, 80, 145))));
      const latch = phase(t, 332, 184);
      const turn = smooth(phase(t, 215, 140));
      opacity(bell, 1 - turn);
      opacity(lock, turn);
      tr(
        lock,
        `translate(0 ${-10 * (1 - turn) + 1.85 * Math.sin(latch * Math.PI * 2) * (1 - latch)})`,
      );
      tr(shackle, `translate(0 ${-7 * (1 - bloom(latch))})`);
    });
  }
  const stems = all(".stem"),
    flowers = all(".flower");
  stems.forEach((stem, i) => {
    const begin = stemStart(stems.length, i);
    const curve = one<SVGPathElement>("path", stem),
      length = curve.getTotalLength();
    const btn = flowers[i],
      label = one(".caption", btn);
    const face = one<SVGUseElement>(".corolla use", btn),
      pose = place(face),
      caption = place(label);
    set(curve, "stroke-dasharray", length);
    const leaves = all("use", stem).map((el) => ({
      pose: place(el),
      sprout: begin + 202 * (1 - (1 - Number(el.dataset.at)) ** (1 / 1.55)),
    }));
    const end = curve.getPointAtLength(0);
    const faceScale = face.transform.baseVal.consolidate()!.matrix.a;
    effects.push((t) => {
      const p = phase(t, begin, 202);
      const travelled = 1 - (1 - p) ** 1.55;
      const remainder = (1 - travelled) * length;
      set(curve, "stroke-dashoffset", -remainder);
      opacity(curve, phase(t, begin, 24));
      leaves.forEach((leaf) => {
        const k = phase(t, leaf.sprout, 132);
        leaf.pose(`rotate(${(1 - k) * 11}) scale(${bloom(k)})`);
      });
      const pt = curve.getPointAtLength(remainder);
      const bud = 0.13 * smooth(phase(t, begin + 86, 104));
      const open = phase(t, begin + 192, 198);
      const scale = bud + 0.87 * bloom(open);
      // The moving bud follows the exact tip, even on a curved stem.
      pose(
        `translate(${(pt.x - end.x) / faceScale} ${(pt.y - end.y) / faceScale}) rotate(${(i % 2 ? 1 : -1) * 15 * (1 - out(open))}) scale(${scale})`,
      );
      const show = phase(t, begin + 265, 133);
      opacity(label, smooth(show));
      caption("translate(0 " + 5 * (1 - out(show)) + ")");
    });
  });
  all(".background > .spark,.solo-art > .spark").forEach((el, i) => {
    const pose = place(el);
    effects.push((t) => {
      const p = phase(t, 200 + ((i * 47) % 245), 180);
      pose(`scale(${bloom(p)}) rotate(${-16 * (1 - p)})`);
      opacity(el, out(p));
    });
  });
  const fly = one(".butterfly"),
    flyPose = place(fly);
  effects.push((t) => {
    const p = phase(t, 157, 427),
      a = smooth(p);
    opacity(fly, smooth(phase(t, 157, 115)));
    flyPose(
      `translate(${-76 * (1 - a)} ${27 * (1 - a) - 21 * Math.sin(a * Math.PI)}) rotate(${-14 * Math.sin(a * Math.PI)}) scale(${1 - 0.49 * Math.sin(p * 3 * Math.PI) ** 2} 1)`,
    );
  });

  return effects;
}

export function sizeGarden(garden: SVGSVGElement, small: boolean) {
  garden.setAttribute("viewBox", small ? "0 0 390 508" : "0 0 1100 464");
  const pose = small ? "translate(188 483) scale(.62)" : "translate(550 432)";
  tr($(".cat"), pose);
  const waiting = $("#waiting");
  if (waiting) tr(waiting, pose);
  garden.dataset.sized = "";
}

export function enterGarden(
  garden: SVGSVGElement,
  small: boolean,
  guest: boolean,
  still: MediaQueryList,
) {
  const waiting = $("#waiting"),
    scene = $("#scene"),
    lock = $("#lock"),
    bell = $(".bell");
  const controls = [$(".actions"), $(".account")];
  const flowers = all(".flower", scene);
  let frame: number | undefined;
  const animations: Animation[] = [];
  function finish() {
    if (frame !== undefined) cancelAnimationFrame(frame);
    waiting.remove();
    lock.removeAttribute("transform");
    lock.firstElementChild!.removeAttribute("transform");
    opacity(scene, 1);
    opacity(lock, guest ? 1 : 0);
    opacity(bell, guest ? 0 : 1);
    animations.forEach((a) => a.cancel());
    controls.forEach((el) => (el.inert = false));
    flowers.forEach((el) => set(el, "tabindex", 0));
    garden.removeAttribute("aria-busy");
  }
  if (still.matches) {
    finish();
    return;
  }
  const duration = flowers.length > 4 ? 730 : flowers.length ? 630 : 590;
  const effects = scenery(garden, small, guest);
  // Let the current breath settle before the butterfly arrives.
  for (const part of [$(".portrait"), $("#chest")]) {
    for (const a of part.getAnimations()) {
      const elapsed = Number(a.currentTime) % 3200;
      a.currentTime = elapsed;
      a.playbackRate = -elapsed / 278;
    }
  }
  flowers.forEach((el) => set(el, "tabindex", -1));
  controls.forEach((el, i) => {
    el.inert = true;
    const a = el.animate(
      [
        { opacity: 0, transform: i ? "none" : "translateY(9px)" },
        { opacity: 1, transform: "none" },
      ],
      { duration: 1000, fill: "both" },
    );
    a.pause();
    animations.push(a);
  });
  const start = performance.now();
  function paint(now: number) {
    const t = still.matches ? duration : Math.max(0, now - start);
    opacity(waiting, 1 - smooth(phase(t, 0, 174)));
    opacity(scene, t > 0 ? 1 : 0);
    effects.forEach((fn) => fn(t));
    animations.forEach(
      (a, i) =>
        (a.currentTime =
          1000 * out(i ? phase(t, 60, 210) : phase(t, duration - 230, 230))),
    );
    if (t >= duration) finish();
    else frame = requestAnimationFrame(paint);
  }
  paint(start);
  return finish;
}
