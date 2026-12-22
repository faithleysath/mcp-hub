import { $, el, row, input, button, confirmButton } from "../ui.js";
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
  let saved = dto.parse(await api("config")),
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
      key:
        | "ipLimit"
        | "publicDaily"
        | "publicHourly"
        | "guaranteedDaily"
        | "extendedDaily",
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
    const enabled = button("匿名新推理", () => {
      config.anonFreeAiEnabled = !config.anonFreeAiEnabled;
      enabled.setAttribute("aria-checked", String(config.anonFreeAiEnabled));
      changed();
    });
    enabled.setAttribute("role", "switch");
    enabled.setAttribute("aria-checked", String(config.anonFreeAiEnabled));
    const labels: Record<keyof Config["prices"], string> = {
      hit: "缓存 / 本地",
      bilibili: "B 站回源",
      "netease-music": "网易云回源",
      "tomato-novel": "番茄回源",
      overviewHit: "导览命中",
      overview: "导览新算",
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
    const name = input("普通工具名"),
      amount = input("回源价", "1");
    amount.type = "number";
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
        el("h3", "单工具覆写"),
        row(
          name,
          amount,
          button("添加", () => {
            const k = name.value.trim();
            if (!/^[a-z][a-z0-9_]{0,79}$/.test(k) || expensiveTools.includes(k))
              throw Error("请填写普通工具名");
            config.overrides[k] = configSchema.shape.overrides.valueType.parse(
              amount.valueAsNumber,
            );
            overrides();
            changed();
          }),
        ),
        list,
      ),
      section(
        "AI 安全阀 · Neurons",
        enabled,
        el(
          "p",
          "公共日池或小时池使用达到 60% 暂停匿名推理。公共与保障日池合计不超过 9,000。",
        ),
        fields("publicDaily", "公共 / 日", 9000),
        fields("publicHourly", "公共 / 时", 9000),
        fields("guaranteedDaily", "余额保障 / 日", 9000),
        fields("extendedDaily", "付费扩展 / 日", 100000),
      ),
    );
    editor.append(
      confirmButton(
        "恢复默认",
        async () => restore(await api("config/reset", "POST")),
        "恢复默认也会解除维护，确认恢复？",
      ),
    );
  }
  render();
}
