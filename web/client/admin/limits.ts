import { $, el, row, input, button, confirmButton } from "../ui.js";
import { toolTitles } from "../../copy/tool-titles.zh-CN";
import { readRegion } from "../loading";
import { api } from "./api";
import {
  services as registry,
  type ServiceSlug,
} from "../../../shared/services";
import {
  configSchema,
  settings as dto,
  type Config,
  expensiveTools,
} from "../../../shared/policy";
declare const SERVICE_CARDS: {
  slug: ServiceSlug;
  count: number;
  ids: string[];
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
  min = 1,
) {
  const range = el("input"),
    out = el("input"),
    n = el("div", "", "slider");
  range.type = "range";
  out.type = "number";
  for (const item of [range, out]) {
    item.min = String(min);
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
export let dirty = false;
addEventListener("beforeunload", (e) => {
  if (dirty) {
    e.preventDefault();
    e.returnValue = true;
  }
});
export async function settings(root: HTMLElement, access: boolean) {
  const area = el("div");
  root.append(area);
  return readRegion(
    area,
    access ? "读取服务维护配置" : "读取定价与额度",
    () => api("config"),
    (data) => renderSettings(area, access, data),
    { skeleton: true },
  );
}
function renderSettings(
  root: HTMLElement,
  access: boolean,
  { ignoredOverrides = 0, ...values }: Config & { ignoredOverrides?: number },
) {
  let ignored = ignoredOverrides,
    saved = dto.parse(values),
    config = structuredClone(saved);

  if (!root.isConnected) return;
  const editor = el("div", "", access ? "panel control" : "panel policies"),
    bar = row();
  root.append(editor, bar);
  bar.classList.add("dirty");

  function changed() {
    dirty = JSON.stringify(config) !== JSON.stringify(saved);
    bar.hidden = !dirty;
  }
  function restore(next: Config) {
    saved = next;
    config = structuredClone(saved);

    render();
  }
  async function save() {
    return commit(false);
  }
  async function commit(reset: boolean) {
    editor.inert = bar.inert = true;
    try {
      const next = reset
        ? await api("config/reset", "POST")
        : await api("config", "PUT", configSchema.parse(config));
      ignored = 0;
      restore(next);
    } finally {
      editor.inert = bar.inert = false;
    }
  }
  bar.append(
    el("b", "未保存"),
    button("保存", save, "primary"),
    button("撤销", () => restore(saved)),
  );
  function render() {
    editor.replaceChildren();
    changed();
    {
      const head = row(
        el("h2", "服务控制"),
        button(
          "定价与额度",
          () => ($("#tabs").children[1] as HTMLElement).click(),
          "soft compact",
        ),
      );
      head.classList.add("spread");
      if (access) editor.append(head);
      else editor.append(el("h2", "服务维护"));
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

      if (access) return;
    }
    const section = (title: string, ...children: HTMLElement[]) => {
      const card = el("section", "", "price-group");
      card.append(el("h2", title), ...children);
      return card;
    };
    const fields = (
      key: "ipLimit" | "freeDaily" | "paidDaily",
      name: string,
      max: number,
    ) =>
      step(
        name,
        config[key],
        max,
        (n) => {
          config[key] = n;
          changed();
        },
        0,
      );

    const labels: Record<keyof Config["prices"], string> = {
      hit: "缓存 / 本地",
      bilibili: "B 站未命中",
      "netease-music": "网易云未命中",
      "tomato-novel": "番茄未命中",
      overviewHit: "导览命中",
      overview: "生成导览",
      frames: "视频截帧",
      preview: "预览图降级",
      subtitle: "官方字幕",
      asrHit: "转写命中",
      asrBase: "转写起步",
      minute: "每分钟转写",
      digest: "梗概起步",
      chapter: "每章新生成",
      run_code: "沙箱起步",
    };
    const prices = el("div", "", "price-grid");
    for (const key of Object.keys(labels) as (keyof typeof labels)[]) {
      const label = el("label", labels[key]),
        field = input(labels[key], String(config.prices[key]));
      field.type = "number";
      field.min = "1";
      field.max = "10000";
      field.required = true;
      field.oninput = () => {
        config.prices[key] = field.valueAsNumber;
        changed();
      };
      label.append(field);
      prices.append(label);
    }
    const name = el("select"),
      amount = input("工具单价", String(config.prices.hit));
    name.setAttribute("aria-label", "选择工具");
    for (const { slug, ids } of SERVICE_CARDS) {
      const group = el("optgroup");
      group.label = services[slug];
      for (const id of ids) {
        if (expensiveTools.includes(id)) continue;
        const option = el("option", toolTitles[id] + " · " + id);
        option.value = id;
        group.append(option);
      }
      name.append(group);
    }
    amount.type = "number";
    amount.min = "1";
    amount.max = "10000";
    const list = el("div");
    function overrides() {
      list.replaceChildren(
        ...Object.entries(config.overrides).map(([k, v]) =>
          row(
            el("code", k),
            String(v),
            button("移除", () => {
              delete config.overrides[k];
              overrides();
              changed();
            }),
          ),
        ),
      );
    }
    overrides();
    editor.prepend(
      section(
        "IP 免费池",
        fields("ipLimit", "Credits / 5 分钟", 1000000),
        el("small", "同一 IP 的匿名与登录请求共享。余额自动支付差额。"),
      ),
      section(
        "工具价目表 · Credits",
        prices,
        el("h3", "单独设置工具价格"),
        el(
          "p",
          "普通工具设置未命中价，本地工具设置调用价。单价不能低于缓存价。",
        ),
        row(
          name,
          amount,
          button("设置价格", () => {
            const price = amount.valueAsNumber;
            if (
              !Number.isInteger(price) ||
              price < config.prices.hit ||
              price > 10000 ||
              price < 1
            )
              throw Error("请输入不低于缓存价、最多 10000 的整数");
            config.overrides[name.value] = price;
            overrides();
            changed();
          }),
        ),
        list,
        ...(ignored
          ? [
              row(
                el(
                  "strong",
                  "已忽略 " + ignored + " 条失效价格，保存后清除",
                  "warn",
                ),
                button("保存并清除", save),
              ),
            ]
          : []),
      ),
      section(
        "AI 每日限额 · Neurons",
        el(
          "p",
          "按 UTC 日重置。使用 IP 免费额度计入免费 AI 池，全额自付计入付费 AI 池。",
        ),
        fields("freeDaily", "免费 AI 池（日上限 0–9,000）", 9000),
        fields("paidDaily", "付费 AI 池（日上限 0–50,000）", 50000),
      ),
    );
    editor.append(
      confirmButton(
        "恢复默认",
        () => commit(true),
        "恢复默认也会解除维护，确认恢复？",
      ),
    );
  }
  render();
}
