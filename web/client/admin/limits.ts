import { $, el, row, input, button, confirmButton } from "../ui.js";
import { api } from "./api";
import {
  services as registry,
  type ServiceSlug,
} from "../../../shared/services";
import {
  tiers,
  highCostDefault,
  configSchema,
  settings as dto,
  expensiveTools as costly,
  aiBudget,
  type Config,
  type Limits,
} from "../../../shared/policy";
declare const SERVICE_CARDS: {
  slug: ServiceSlug;
  count: number;
  poster: number;
  url: string;
}[];
const services: Record<string, string> = Object.fromEntries(
  registry.map((s) => [s.slug, s.name]),
);
export function step(
  label: string,
  value: number,
  max: number,
  change: (v: number) => void,
) {
  const range = el("input"),
    out = el("input"),
    n = el("div", "", "slider");
  range.type = "range";
  out.type = "number";
  for (const item of [range, out]) {
    item.min = "1";
    item.max = String(max);
    item.value = String(value);
    item.required = true;
    item.setAttribute("aria-label", label);
    item.addEventListener("input", () => {
      if (item.validity.valid) move(item.value);
    });
  }
  out.addEventListener("change", () => move(out.value || range.value));
  function move(v: string | number) {
    range.value = String(v);
    out.value = range.value;
    change(+range.value);
  }
  n.append(
    el("label", label),
    range,
    row(
      button("−", () => move(+range.value - 1), "plain"),
      out,
      button("+", () => move(+range.value + 1), "plain"),
    ),
  );
  return n;
}
function fill(c: Config) {
  for (const s of [...registry.map((e) => e.slug), "hub"] as const)
    c.anonymousByService[s] ??= { ...c.anonymous };
  for (const { slug: s } of registry)
    c.globalByService[s] ??= { ...tiers.global };
  for (const name of costly) c.highCost[name] ??= { ...highCostDefault };
  return c;
}
export let dirty = false;
addEventListener("beforeunload", (e) => {
  if (dirty) {
    e.preventDefault();
    e.returnValue = true;
  }
});
export async function settings(root: HTMLElement, access: boolean) {
  let saved = dto.parse(await api("config")),
    config = structuredClone(saved);
  if (!access) fill(config);
  if (!root.isConnected) return;
  const editor = el("div", "", access ? "panel control" : "panel policies"),
    bar = row();
  root.append(editor, bar);
  bar.classList.add("dirty");
  const summaries: (() => void)[] = [];
  function changed() {
    summaries.forEach((refresh) => refresh());
    dirty =
      JSON.stringify(config) !==
      JSON.stringify(access ? saved : fill(structuredClone(saved)));
    bar.hidden = !dirty;
  }
  function restore(next: Config) {
    saved = next;
    config = structuredClone(saved);
    if (!access) fill(config);
    render();
  }
  bar.append(
    el("b", "未保存"),
    button(
      "保存",
      async () => {
        editor.inert = bar.inert = true;
        try {
          restore(await api("config", "PUT", configSchema.parse(config)));
        } finally {
          editor.inert = bar.inert = false;
        }
      },
      "primary",
    ),
    button("撤销", () => restore(saved)),
  );
  function render() {
    summaries.length = 0;
    editor.replaceChildren();
    changed();
    if (access) {
      const head = row(
        el("h2", "服务控制"),
        button(
          "调整限流",
          () => ($("#tabs").children[1] as HTMLElement).click(),
          "soft compact",
        ),
      );
      head.classList.add("spread");
      editor.append(head);
      for (const { slug, poster, count, url } of SERVICE_CARDS) {
        const state = config.services[slug] ?? { enabled: true };
        const link = el("a"),
          img = el("img", "", "poster" + poster);
        img.src = url;
        img.width = 53;
        img.height = 44;
        img.alt = "";
        link.href = "/servers/" + slug;
        link.append(img, services[slug], " ↗");
        const badge = el("span"),
          message = input("维护公告", state.maintenanceMessage, 240);
        function update() {
          toggle.setAttribute("aria-checked", String(!state.enabled));
          message.hidden = state.enabled;
          badge.textContent = state.enabled ? "在线" : "维护";
          badge.className = state.enabled ? "tag online" : "tag warn";
        }
        const toggle = button("维护", () => {
          state.enabled = !state.enabled;
          config.services[slug] = state;
          update();
          changed();
        });
        toggle.setAttribute("role", "switch");
        toggle.setAttribute("aria-label", services[slug] + "维护");
        update();
        message.addEventListener("input", () => {
          state.maintenanceMessage = message.value;
          config.services[slug] = state;
          changed();
        });
        const line = el("div", "", "serviceRow");
        line.append(
          link,
          el("span", count + " 个工具"),
          badge,
          row(toggle, message),
        );
        editor.append(line);
      }
      return;
    }
    function preset(scale: number) {
      const c = fill({
        ...dto.parse({}),
        anonymousByService: {},
        globalByService: {},
        highCost: {},
        aiDailyNeuronsCap: scale < 1 ? 6000 : aiBudget.total,
        services: config.services,
      });
      for (const v of [
        c.anonymous,
        c.user,
        ...Object.values(c.anonymousByService),
        ...Object.values(c.globalByService),
        ...Object.values(c.highCost),
      ]) {
        if (!v) continue;
        v.minute = Math.round(v.minute * scale);
        v.burst = Math.round(v.burst * scale);
      }
      config = c;
      render();
    }
    editor.append(
      row(
        ...["保守", "标准", "宽松"].map((v, i) =>
          button(v, () => preset([0.5, 1, 1.25][i])),
        ),
        confirmButton(
          "恢复默认",
          async () => restore(await api("config/reset", "POST")),
          "恢复默认也会解除维护，确认恢复？",
        ),
      ),
    );
    function group(label: string, value: () => string) {
      const details = el("details", "", "fold");
      const summary = el("summary", label),
        count = el("small");
      const refresh = () => (count.textContent = value());
      summaries.push(refresh);
      refresh();
      summary.append(count);
      details.append(summary);
      editor.append(details);
      return details;
    }
    function pair(
      label: string,
      v: Limits,
      max = 1500,
      parent: HTMLElement = editor,
    ) {
      const card = el("article");
      card.append(
        el("b", label),
        step("每分钟", v.minute, max, (n) => {
          v.minute = n;
          changed();
        }),
        step("每 10 秒", v.burst, max === 30 ? 10 : max / 5, (n) => {
          v.burst = n;
          changed();
        }),
      );
      parent.append(card);
    }
    pair("全局匿名 IP", config.anonymous);
    pair("登录用户", config.user);
    editor.append(
      el("h2", "AI 预算"),
      step("Neurons / 日", config.aiDailyNeuronsCap, aiBudget.total, (n) => {
        config.aiDailyNeuronsCap = n;
        changed();
      }),
    );
    for (const { slug: s, name: label } of [
      ...registry,
      { slug: "hub" as const, name: "Code Mode" },
    ]) {
      const anon = config.anonymousByService[s]!;
      const global = s === "hub" ? undefined : config.globalByService[s]!;
      const service = group(
        label,
        () =>
          "匿名 " +
          anon.minute +
          (global ? " · 全局 " + global.minute : "") +
          " 次/分",
      );
      if (s === "bilibili")
        service.append(
          el("p", "hk-vps · 并发 3 / 每分钟 100 次 / 媒体 2 GiB 每日。"),
        );
      pair("匿名 IP", anon, 1500, service);
      if (global) pair("全局", global, 1200, service);
    }
    const expensive = group("高成本工具", () => {
      const custom = costly.filter((name) => {
        const v = config.highCost[name]!;
        return (
          v.minute !== highCostDefault.minute ||
          v.burst !== highCostDefault.burst
        );
      });
      return custom.length + " 项已自定义";
    });
    for (const name of costly)
      pair(name, config.highCost[name]!, 30, expensive);
  }
  render();
}
