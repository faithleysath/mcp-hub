import { $, el, row, button, segment } from "../ui.js";
import { readRegion } from "../loading";
import { api } from "./api";
import { settings } from "./limits";
const svg = (tag: string) =>
  document.createElementNS("http://www.w3.org/2000/svg", tag);
function chart(
  rows: { bucket: string; calls: number; outcome: string; group: string }[],
) {
  const groups = new Map();
  for (const r of rows) {
    const bucket = groups.get(r.bucket) || [0, 0, 0];
    const n = Number(r.calls);
    bucket[0] += n;
    if (["error", "busy"].includes(r.group)) bucket[1] += n;
    if (r.group === "rate_limited") bucket[2] += n;
    groups.set(r.bucket, bucket);
  }
  const entries = Array.from(groups).sort(([a], [b]) =>
    String(a).localeCompare(String(b)),
  );

  const plot = svg("svg"),
    values = entries.map(([, v]) => v[0]),
    max = Math.max(1, ...values);
  plot.setAttribute("viewBox", "0 0 600 120");
  plot.setAttribute("preserveAspectRatio", "none");
  plot.setAttribute("role", "img");
  plot.setAttribute("aria-label", "请求趋势");
  values.forEach((v, i) => {
    const bar = svg("rect"),
      w = 600 / values.length,
      h = (118 * v) / max;
    for (const [k, value] of Object.entries({
      x: i * w,
      y: 120 - h,
      width: w * 0.79,
      height: h,
      rx: 4,
      tabindex: 0,
    }))
      bar.setAttribute(k, String(value));
    const tip = svg("title");
    tip.textContent = entries[i][0] + " · " + v + " 次";
    bar.append(tip);
    plot.append(bar);
  });
  const sum = (i: number) =>
    entries.reduce((n, [, v]) => n + v[i], 0).toLocaleString();
  const metrics = row(
    el("b", sum(0)),
    el("span", "错误 / 繁忙 " + sum(1)),
    el("span", "限速 " + sum(2)),
  );
  metrics.className = "metrics";
  const graph = el("div", "", "graph");
  graph.append(plot);
  const axis = row(
    el("span", entries[0]?.[0] ?? "暂无数据"),
    el("span", entries.length > 1 ? entries.at(-1)![0] : ""),
  );
  axis.classList.add("spread", "axis");
  return [metrics, graph, axis];
}
function gauge(title: string, used: number, cap: number) {
  const card = el("section", "", "panel budget"),
    meter = el("div", "", "meter"),
    ring = svg("svg"),
    ratio = cap ? Math.min(1, used / cap) : 1;
  ring.setAttribute("viewBox", "0 0 216 120");
  for (const fill of [false, true]) {
    if (fill && ratio === 0) continue;
    const arc = svg("path");
    arc.setAttribute("d", "M12 108a96 96 0 0 1 192 0");
    arc.setAttribute("pathLength", "100");
    if (fill) {
      arc.setAttribute("stroke", ratio === 1 ? "#d94e32" : "#ffbd26");
      arc.setAttribute("stroke-dasharray", ratio * 100 + " 100");
    }
    ring.append(arc);
  }
  meter.append(
    ring,
    el("b", Math.round(ratio * 100) + "%"),
    el("span", ratio === 1 ? "已熔断" : "今日已用"),
  );
  const head = row(
    el("h2", title),
    button(
      "调整",
      () => ($("#tabs").children[1] as HTMLElement).click(),
      "plain",
    ),
  );
  head.classList.add("spread");
  card.append(
    head,
    meter,
    el("p", used.toLocaleString() + " / " + cap.toLocaleString() + " Neurons"),
  );
  return card;
}
export async function overview(root: HTMLElement) {
  let period = "24h",
    filter = "全部",
    confirmed = false;
  const windows = el("div", "", "segments"),
    filters = el("div", "", "segments"),
    dash = el("div", "", "dash"),
    panel = el("section", "", "panel"),
    result = el("div"),
    note = el("div"),
    range = el("small");
  const head = row(el("h2", "请求量"), windows, filters);
  head.classList.add("spread");
  const summary = el("div", "", "chart-note");
  summary.append(range, note);
  panel.append(head, summary, result);
  const skeleton = el("div", "", "placeholder");
  skeleton.setAttribute("aria-hidden", "true");
  const metrics = el("div", "", "metrics");
  metrics.append(el("b", "\u00a0"), el("span", "", "bone"));
  skeleton.append(metrics, el("div", "", "graph"), el("div", "\u00a0", "axis"));
  result.append(skeleton);
  dash.append(panel);
  for (const title of ["免费 AI 池", "付费 AI 池"]) {
    const card = el("section", "", "panel budget placeholder");
    card.inert = true;
    card.append(
      row(el("h2", title), el("button")),
      el("div", "", "meter"),
      el("p", "\u00a0"),
    );
    dash.append(card);
  }
  root.append(dash);
  const auth: Record<string, string> = {
    全部: "all",
    匿名: "anon",
    "API Key": "key",
    OAuth: "oauth",
  };
  function select(w: string, f: string) {
    for (const group of [windows, filters])
      for (const b of group.children)
        b.setAttribute(
          "aria-pressed",
          String(b.textContent === (group === windows ? w : f)),
        );
  }
  function load(w: string, f: string) {
    return readRegion(
      result,
      "更新请求量 · " + w + " / " + f,
      () => api("overview?window=" + w + "&auth=" + auth[f]),
      ({ rows, used, cap }) => {
        result.replaceChildren(...chart(rows));
        dash.replaceChildren(
          panel,
          gauge("免费 AI 池", used.freeDaily, cap.freeDaily),
          gauge("付费 AI 池", used.paidDaily, cap.paidDaily),
        );
        period = w;
        filter = f;
        select(w, f);
        confirmed = true;
        range.textContent = "当前数据 · " + w + " / " + f;
      },
      {
        slot: note,
        mini: confirmed,
        failed: () => select(period, filter),
      },
    );
  }
  const selected = (group: HTMLElement) =>
    $("[aria-pressed=true]", group).textContent;
  segment(windows, ["24h", "7d", "30d"], period, (v) => {
    void load(v, selected(filters));
  });
  segment(filters, Object.keys(auth), filter, (v) => {
    void load(selected(windows), v);
  });
  await Promise.all([load(period, filter), settings(root, true)]);
}
