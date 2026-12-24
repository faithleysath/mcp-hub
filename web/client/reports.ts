import { $, button, copy, el, input, row, segment, problem } from "./ui";
import { api } from "./account";
import { catalogInfo } from "./services";
const names = (): Record<string, string> => ({
  hub: "MCP Hub",
  ...Object.fromEntries(catalogInfo().map((s) => [s.slug, s.title])),
});
type Call = {
  id: string;
  trace_id: string;
  parent_id: string | null;
  child_count: number;
  service: string;
  tool: string;
  duration_ms: number;
  status: string;
  error_code: string | null;
  created_at: number;
  auth_label: string;
  cache_status: string;
  args_preview: string;
};
export const diagnostic = (trace: string) =>
  'curl -H "Authorization: Bearer $MCP_DEBUG_KEY" https://mcp.isok.dev/api/debug/traces/' +
  encodeURIComponent(trace);
function outcome(c: Call) {
  return c.status === "ok"
    ? el("span", "成功", "success")
    : el("span", c.error_code || "失败", "failure");
}
const duration = (c: Call) =>
  c.duration_ms >= 1000
    ? (c.duration_ms / 1000).toFixed(2) + " s"
    : c.duration_ms + " ms";
function record(c: Call) {
  const details = el("details", "", "log"),
    summary = el("summary"),
    grid = el("span", "", "loggrid"),
    tool = el("span", "", "toolname");
  tool.append(
    el("b", c.tool),
    el(
      "small",
      names()[c.service] +
        (c.parent_id
          ? " · 子调用"
          : c.child_count
            ? " · " + c.child_count + " 个子调用"
            : ""),
    ),
  );
  grid.append(
    el("time", new Date(c.created_at).toLocaleTimeString("zh-CN")),
    tool,
    outcome(c),
    el("span", duration(c), "duration"),
    el("span", c.cache_status, "cache"),
    el("span", c.auth_label, "source"),
    $<HTMLTemplateElement>("#expand").content.cloneNode(true),
  );
  summary.append(grid);
  const trace = el("div", "", "trace"),
    line = el("div", "", "trace-line"),
    addr = el("div", "", "addr");
  addr.append(
    el("code", c.trace_id),
    copy(el("button", "复制", "plain"), () => c.trace_id),
  );
  line.append(el("span", "trace_id"), addr);
  trace.append(
    line,
    row(
      el(
        "small",
        new Date(c.created_at).toLocaleString() + " · " + c.args_preview,
      ),
      copy(el("button", "复制诊断命令", "plain blue"), () =>
        diagnostic(c.trace_id),
      ),
    ),
  );
  details.append(summary, trace);
  if (c.tool === "run_code" || c.parent_id)
    details.addEventListener("toggle", async () => {
      if (!details.open || trace.querySelector("ol")) return;
      const tree = el("ol", "", "tree");
      trace.append(tree);
      try {
        const data = await api("/api/debug/traces/" + c.trace_id);
        for (const child of [data.root, ...data.children] as Call[]) {
          const li = el("li", "", child.id === c.id ? "matched" : "");
          li.append(
            el("code", child.service + "." + child.tool),
            outcome(child),
            el("span", duration(child)),
            el("span", child.cache_status),
          );
          tree.append(li);
        }
      } catch (e) {
        tree.remove();
        problem(e);
      }
    });
  return details;
}
export function select(label: string, options: string[][]) {
  const s = el("select");
  s.setAttribute("aria-label", label);
  for (const [v, text] of options) {
    const o = el("option", text);
    o.value = v;
    s.append(o);
  }
  return s;
}
export async function logs(root: HTMLElement) {
  const service = select("服务", [
      ["", "全部服务"],
      ...Object.entries(names()),
    ]),
    search = input("工具或 trace_id", "", 128),
    status = select("状态", [
      ["", "全部状态"],
      ["ok", "成功"],
      ["tool_error", "工具错误"],
      ["error", "错误"],
      ["timeout", "超时"],
      ["busy", "繁忙"],
    ]);
  const [keys, grants] = await Promise.all([
    api("/api/me/keys"),
    api("/api/me/grants"),
  ]);
  const credential = select("凭据", [
    ["", "全部凭据"],
    ["key", "API Key"],
    ["oauth", "OAuth"],
    ...keys
      .filter((k: any) => k.role === "mcp")
      .map((k: any) => [k.id, k.label]),
    ...grants.map((g: any) => [g.id, g.name]),
  ]);
  const filters = el("div", "", "filters"),
    list = el("div");
  const reset = button(
    "重置",
    () => {
      for (const field of [service, search, status, credential])
        field.value = "";
      return refresh();
    },
    "plain",
  );
  filters.append(service, search, status, credential, reset);
  root.replaceChildren(filters, list);
  let revision = 0;
  async function refresh(cursors = [""]) {
    const current = ++revision,
      q = new URLSearchParams({
        limit: "8",
        service: service.value,
        status: status.value,
        search: search.value.trim(),
      });
    if (credential.value)
      q.set(
        ["key", "oauth"].includes(credential.value)
          ? "auth_kind"
          : "credential_id",
        credential.value,
      );
    if (cursors.at(-1)) q.set("cursor", cursors.at(-1)!);
    const data = await api("/api/me/logs?" + q);
    if (current !== revision) return;
    const labels = el("div", "", "loggrid labels");
    labels.append(
      ...["时间", "服务 / 工具", "状态", "耗时", "缓存", "凭据"].map((x) =>
        el("span", x),
      ),
    );
    const prev = button("上一页", () => refresh(cursors.slice(0, -1))),
      next = button("下一页", () => refresh([...cursors, data.next_cursor]));
    prev.disabled = cursors.length === 1;
    next.disabled = !data.next_cursor;
    const paging = row(
      el("small", "近 30 天 · 本页 " + data.calls.length + " 条"),
      row(prev, String(cursors.length), next),
    );
    paging.classList.add("spread", "paging");
    list.replaceChildren(
      data.calls.length ? labels : el("div", "没有符合条件的调用", "empty"),
      ...data.calls.map(record),
      paging,
    );
  }
  for (const field of [service, status, credential])
    field.addEventListener("change", () => refresh().catch(problem));
  let timer: number;
  search.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(() => refresh().catch(problem), 250);
  });
  await refresh();
}
type Usage = {
  day: string;
  provider: string;
  model_or_op: string;
  units: number | null;
  unit_type: string;
  estimated_usd: number | null;
  call_count: number;
};
export function series(rows: Usage[], from: string, count: number) {
  return Array.from({ length: count }, (_, i) => {
    const day = new Date(Date.parse(from) + 86400000 * i)
      .toISOString()
      .slice(0, 10);
    return {
      day,
      total: rows
        .filter((r) => r.day === day)
        .reduce((n, r) => n + (r.estimated_usd ?? 0), 0),
    };
  });
}
const usd = (n: number | null) => (n === null ? "—" : "$" + n.toFixed(5));
export async function usage(root: HTMLElement, count = 7) {
  const { daily, totals, from } = await api(
    "/api/me/usage?range=" + count + "d",
  );
  const rows = series(daily, from, count),
    max = Math.max(...rows.map((x) => x.total)),
    sum = rows.reduce((n, x) => n + x.total, 0);
  const trend = el("div", "", "panel trend"),
    ranges = el("div", "", "segments"),
    heading = row(el("h2", "估算开销 · USD"), ranges);
  heading.classList.add("spread");
  const plot = el("div", "", "plot"),
    table = el("div"),
    summary = row(el("b", usd(sum)), el("small", "日均 " + usd(sum / count)));
  summary.classList.add("sum");
  let selected = "";
  function show(day: string) {
    selected = day;
    for (const b of Array.from(plot.children))
      b.setAttribute(
        "aria-pressed",
        String((b as HTMLElement).dataset.day === day),
      );
    const title = row(
      el("h2", day || "按上游汇总"),
      button("查看全部", () => show(""), "plain blue"),
    );
    title.classList.add("spread", "group-title");
    table.replaceChildren(title);
    for (const [name, price] of [
      ["ElevenLabs", "$0.40/小时 · 关键词 +25%"],
      ["Workers AI", "按模型计价 · 实际 Token"],
      ["Cloudflare R2", "A $4.50 / B $0.36 每百万次"],
      ["香港媒体", "$0.012/GiB · 请求与响应"],
    ])
      table.append(row(el("b", name), el("small", price)));
    const records: Usage[] = day
      ? daily.filter((r: Usage) => r.day === day)
      : totals;
    for (const item of records) {
      const line = el("div", "", "usage-row"),
        provider = el("div", item.provider),
        amount = el("div", (item.units ?? "未知") + " " + item.unit_type);
      provider.append(el("small", item.model_or_op));
      amount.append(el("small", item.call_count + " 次请求"));
      line.append(provider, amount, el("strong", usd(item.estimated_usd)));
      table.append(line);
    }
    if (!records.length) table.append(el("p", "暂无记录", "empty"));
  }
  for (const [i, r] of rows.entries()) {
    const b = button("", () => show(selected === r.day ? "" : r.day));
    b.dataset.day = r.day;
    b.setAttribute("aria-label", r.day + " · " + usd(r.total));
    const ns = "http://www.w3.org/2000/svg",
      svg = document.createElementNS(ns, "svg"),
      rect = document.createElementNS(ns, "rect"),
      h = max ? (r.total / max) * 93 : 0;
    svg.setAttribute("viewBox", "0 0 50 100");
    svg.setAttribute("preserveAspectRatio", "none");
    for (const [k, v] of Object.entries({
      width: 50,
      height: h,
      y: 100 - h,
      rx: 4,
    }))
      rect.setAttribute(k, String(v));
    svg.append(rect);
    b.append(svg);
    if (count === 7 || i % 6 === 0 || i === 29)
      b.append(el("small", r.day.slice(5)));
    plot.append(b);
  }
  const byDay = el("details");
  byDay.append(el("summary", "按日明细 · UTC"));
  for (const day of rows.toReversed())
    byDay.append(
      button(day.day + " · " + usd(day.total), () => show(day.day), "plain"),
    );
  trend.append(heading, summary, plot);
  show("");
  root.replaceChildren(
    trend,
    table,
    byDay,
    el("small", "仅汇总可估算部分，— 表示无报价或用量未知。非供应商账单。"),
  );
  segment(ranges, ["近 7 天", "近 30 天"], "近 " + count + " 天", (v) =>
    usage(root, v === "近 7 天" ? 7 : 30),
  );
}
