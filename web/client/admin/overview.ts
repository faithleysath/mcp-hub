import { $, el, row, button, segment } from "../ui.js";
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
    auth = "all",
    version = 0;
  const windows = el("div", "", "segments"),
    filters = el("div", "", "segments"),
    dash = el("div", "", "dash"),
    panel = el("section", "", "panel"),
    result = el("div");
  const head = row(el("h2", "请求量"), windows, filters);
  head.classList.add("spread");
  panel.append(head, result);
  dash.append(panel);
  root.append(dash);
  async function load() {
    const request = ++version;
    const { rows, used, cap } = await api(
      "overview?window=" + period + "&auth=" + auth,
    );
    if (version !== request) return;
    result.replaceChildren(...chart(rows));
    dash.replaceChildren(
      panel,
      gauge("免费公共池", used.publicDaily, cap.publicDaily),
      gauge("余额保障池", used.guaranteedDaily, cap.guaranteedDaily),
      gauge("付费扩展池", used.extendedDaily, cap.extendedDaily),
    );
  }
  segment(windows, ["24h", "7d", "30d"], period, (v) => {
    period = v;
    return load();
  });
  segment(filters, ["全部", "匿名", "登录"], "全部", (v) => {
    auth = { 全部: "all", 匿名: "anon", 登录: "key" }[v]!;
    return load();
  });

  await Promise.all([load(), settings(root, true)]);
}
