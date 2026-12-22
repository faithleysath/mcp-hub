import {
  $,
  all,
  el,
  row,
  input,
  button,
  confirmButton,
  segment,
  copy,
  showDialog,
  vault,
  submitOnEnter,
  on,
  problem,
} from "./ui.js";
import { base, connect } from "./connect";
import type { States } from "./ui";
type Selection = { tools?: string[]; services?: string[]; exclude?: string[] };
function matches(config: Selection, id: string) {
  return (
    ((!config.services && !config.tools) ||
      config.services?.includes(id.split(".")[0]) ||
      config.tools?.includes(id)) &&
    !config.exclude?.includes(id)
  );
}
function picker(
  root: HTMLElement,
  config: Selection,
  states: States,
  update: (s: Selection | null) => void,
) {
  const selected = new Set<string>();
  const groups = all("section", root).map((section) => {
    const slug = section.dataset.service,
      toggle = $("button", section),
      chips = all("[data-id]", section),
      ids = chips.map((b) => b.dataset.id!);
    for (const id of ids) if (matches(config, id)) selected.add(id);
    on(toggle, () => {
      const remove = ids.some((id) => selected.has(id));
      for (const id of ids) remove ? selected.delete(id) : selected.add(id);
      paint();
    });
    chips.forEach((b, i) =>
      on(b, () => {
        selected.has(ids[i]) ? selected.delete(ids[i]) : selected.add(ids[i]);
        paint();
      }),
    );
    return { slug, ids, toggle, chips, count: $("small", section) };
  });
  function paint() {
    for (const { slug, ids, toggle, chips, count } of groups) {
      const n = ids.filter((x) => selected.has(x)).length;
      count.textContent =
        n +
        "/" +
        ids.length +
        (states[slug!]?.status === "maintenance" ? " · 维护中" : "");
      toggle.setAttribute("aria-checked", String(n > 0));
      chips.forEach((b, i) =>
        b.setAttribute("aria-pressed", String(selected.has(ids[i]))),
      );
    }
    update(selected.size ? { tools: [...selected] } : null);
  }
  paint();
}

let me: {
  balance: number;
  used: number;
  limit: number;
  resetsAt: number;
  csrf: string;
  status: string;
  login: string;
} | null;
export async function api(path: string, method = "GET", body?: unknown) {
  const res = await fetch(path, {
    method,
    headers:
      method === "GET"
        ? {}
        : { "Content-Type": "application/json", "X-CSRF-Token": me!.csrf },
    body: JSON.stringify(body),
  });
  if (!res.ok)
    throw Error(
      res.status === 409
        ? "已达数量上限"
        : res.status === 400
          ? "请检查名称或工具选择"
          : "操作未完成，请刷新后检查登录状态",
    );
  return res.status === 204 ? null : res.json();
}
const keys = "/api/me/keys",
  endpoints = "/api/me/endpoints";
export async function account(root: HTMLElement, states: States) {
  root.replaceChildren();
  if (!me) {
    const link = el("a", "使用 GitHub 登录", "primary");
    link.href = "/auth/github";
    const cat = el("img");
    cat.src = $<HTMLImageElement>(".brand img").src;
    cat.width = 278;
    cat.height = 210;
    cat.alt = "";
    const card = el("div", "", "sign");
    card.append(cat, el("h1", "我的空间"), link);
    root.append(card);
    return;
  }
  if (me.status === "disabled") {
    root.append(el("h1", "账号已停用，请联系管理员"));
    return;
  }
  root.append(
    row(
      $<HTMLTemplateElement>("template#sticker").content.cloneNode(
        true,
      ) as DocumentFragment,
      el("h1", "我的空间"),
      el("strong", "@" + me.login),
      button("退出", async () => {
        await api("/auth/logout", "POST");

        location.reload();
      }),
    ),
  );
  const free = el("section"),
    balance = el("section"),
    progress = el("progress"),
    time = el("small"),
    wallet = el("div", "", "wallet");
  progress.setAttribute("aria-label", "本窗口免费额度已用");
  const amount = el("strong"),
    total = el("strong");
  free.append(el("small", "当前 IP · 5 分钟免费池"), amount, progress, time);
  balance.append(
    el("small", "个人余额"),
    total,
    el(
      "small",
      "免费额度用完后自动扣余额。公共 AI 池不足时，新推理可全额从余额支付。",
    ),
  );
  wallet.append(free, balance);
  root.append(wallet);
  async function tick() {
    if (!me || !root.isConnected) return;
    if (Date.now() >= me.resetsAt) me = await api("/api/me");
    if (!me) return;
    progress.max = me.limit || 1;
    progress.value = me.used;
    amount.textContent = me.used + " / " + me.limit + " Credits 已用";
    total.textContent = me.balance.toLocaleString() + " Credits";
    const left = Math.max(0, Math.ceil((me.resetsAt - Date.now()) / 1000));
    time.textContent =
      Math.floor(left / 60) +
      ":" +
      String(left % 60).padStart(2, "0") +
      " 后重置";
    setTimeout(() => tick().catch(problem), 1000);
  }
  await tick();
  const ledger = el("section");
  ledger.hidden = true;
  async function loadLedger() {
    const rows = await api("/api/me/ledger");
    ledger.replaceChildren(
      el("h2", rows.length ? "最近 100 条余额变动" : "暂无余额变动"),
      ...rows.map((x: any) =>
        row(
          el("small", new Date(x.created_at).toLocaleString()),
          el("code", x.kind === "admin" ? "人工调整" : x.ref),
          x.note || "",
          el("strong", (x.delta > 0 ? "+" : "") + x.delta),
          "余额 " + x.balance_after,
        ),
      ),
    );
  }
  const keyPanel = el("section"),
    endpointPanel = el("section"),
    safe = el("div");
  const tabs = el("div", "", "tabs");
  root.append(tabs, safe, keyPanel, endpointPanel, ledger);
  segment(tabs, ["API Key", "自定义端点", "余额流水"], "API Key", (v) => {
    keyPanel.hidden = v !== "API Key";
    endpointPanel.hidden = v !== "自定义端点";
    ledger.hidden = v !== "余额流水";
    if (!ledger.hidden) loadLedger().catch(problem);
  });
  endpointPanel.hidden = true;
  async function showKeys() {
    const items = (await api(keys)).filter(
      (k: { revoked_at: number | null }) => !k.revoked_at,
    );
    const label = input("Key 标签");
    const create = button(
      "+ 新建 Key",
      async () => {
        const result = await api(keys, "POST", { label: label.value });
        safe.append(vault(result.key));
        await showKeys();
      },
      "primary",
    );
    submitOnEnter(label, create);
    create.disabled = items.length >= 5;
    keyPanel.replaceChildren(
      row(el("small", items.length + " / 5"), label, create),
    );

    for (const k of items) {
      const path = keys + "/" + k.id;
      const name = button(k.label + " ✎", () => {
        const field = input("Key 标签", k.label);
        const edit = row(
          field,
          submitOnEnter(
            field,
            button("保存", async () => {
              await api(path, "PATCH", { label: field.value });
              await showKeys();
            }),
          ),
          button("取消", () => {
            edit.replaceWith(name);
            name.focus();
          }),
        );
        name.replaceWith(edit);
        field.focus();
      });
      const item = row(
        name,
        el("code", k.key_prefix + "…"),
        el(
          "small",
          k.last_used_at
            ? "最近 " + new Date(k.last_used_at).toLocaleString()
            : "未使用",
        ),
        confirmButton("吊销", async () => {
          await api(path, "DELETE");
          safe.replaceChildren();
          await showKeys();
        }),
      );
      item.classList.add("item");
      keyPanel.append(item);
    }
  }
  async function showEndpoints() {
    const items = await api(endpoints);
    const add = el("button", "+ 新建端点", "primary");
    add.addEventListener("click", () => {
      add.disabled = true;
      edit({ name: "", config: {} });
    });
    add.disabled = items.length >= 10;
    const instructions = el("details", "", "fold");
    instructions.append(
      el("summary", "Code Mode · 仅限本人的 API Key"),
      el(
        "p",
        "使用 X-API-Key 请求头传入本人的 API Key，使用共享免费额度及个人余额。",
      ),
    );
    endpointPanel.replaceChildren(
      row(el("small", items.length + " / 10"), add),
      instructions,
    );
    for (const item of items) edit(item);
    function edit(item: { name: string; id?: string; config: Selection }) {
      const path = endpoints + "/" + item.id,
        card = el("article", "", "panel"),
        title = input("端点名称", item.name);
      const fragment = $<HTMLTemplateElement>("#editor").content.cloneNode(
        true,
      ) as DocumentFragment;
      const selector = $(".picker", fragment);
      const form = el("div");
      const ids = all("[data-id]", selector).map((b) => b.dataset.id!);
      const services = all("[data-service]", selector).map(
        (b) => b.dataset.service,
      );
      let config: Selection | null = null;
      picker(selector, item.config, states, (v) => (config = v));

      const save = button(
        "保存",
        async () => {
          if (!config) throw Error("请至少选择一个工具");
          await api(item.id ? path : endpoints, item.id ? "PUT" : "POST", {
            name: title.value,
            config,
          });
          await showEndpoints();
        },
        "primary",
      );
      submitOnEnter(title, save);
      const remove = confirmButton("删除", async () => {
        await api(path, "DELETE");
        await showEndpoints();
      });
      const current = ids.filter((id) => matches(item.config, id));
      form.append(
        row(title, save, item.id ? remove : button("取消", showEndpoints)),
        selector,
      );
      if (item.id) {
        const url = base + "/c/" + item.id;
        const dialog = $<HTMLDialogElement>("dialog", fragment);
        connect($(".connect", dialog), url, true);
        on($(".close", dialog), () => dialog.close());
        const names = all("[data-service]", selector)
          .filter((s) =>
            current.some((id) => id.startsWith(s.dataset.service + ".")),
          )
          .map((s) => $("[role=switch]", s).textContent);
        form.hidden = true;
        const toggle = button("编辑", (b) => {
          form.hidden = !form.hidden;
          b.textContent = form.hidden ? "编辑" : "收起";
          b.setAttribute("aria-expanded", String(!form.hidden));
          if (!form.hidden) title.focus();
        });
        toggle.setAttribute("aria-expanded", "false");
        card.append(
          el("h3", item.name),
          el("p", [current.length + " 个工具", ...names].join(" · ")),
          row(
            copy(el("button", "复制地址", "soft"), () => url),
            button("接入", (b) => showDialog(dialog, b)),
            toggle,
          ),
          dialog,
        );
      }
      const valid = current.filter(
        (id) => states[id.split(".")[0]]?.status !== "maintenance",
      );
      if (
        item.id &&
        (!current.length ||
          valid.length !== current.length ||
          item.config.services?.some((s) => !services.includes(s)) ||
          [...(item.config.tools || []), ...(item.config.exclude || [])].some(
            (id) => !ids.includes(id),
          ))
      ) {
        const warning = row(el("strong", "含失效或维护工具"));
        if (valid.length)
          warning.append(
            button("清理", async () => {
              await api(path, "PUT", {
                name: item.name,
                config: { tools: valid },
              });
              await showEndpoints();
            }),
          );
        else warning.append("无可用工具，请重新选择或删除");
        warning.classList.add("warn");
        card.append(warning);
      }
      card.append(form);
      if (item.id) endpointPanel.append(card);
      else {
        add.parentElement!.after(card);
        title.focus();
      }
    }
  }
  await Promise.all([showKeys(), showEndpoints()]);
}
export async function session() {
  const res = await fetch("/api/me");
  if (res.ok) me = await res.json();
  else if (res.status !== 401) throw Error("账号加载失败");
  else if (res.headers.get("content-type")?.includes("application/json"))
    me = await res.json();
}
