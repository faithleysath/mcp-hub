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
} from "./ui.js";
import { readRegion, cancelRead } from "./loading";
import { base, connect } from "./connect";
import type { States } from "./ui";
type Selection = { tools?: string[]; services?: string[]; exclude?: string[] };
export function cleanSelection(
  config: Selection,
  ids: string[],
  services: string[],
) {
  let removed = 0;
  const clean: Selection = {};
  for (const key of ["services", "tools", "exclude"] as const) {
    const list = config[key];
    if (!list) continue;
    const kept = list.filter((id) =>
      (key === "services" ? services : ids).includes(id),
    );
    removed += list.length - kept.length;
    if (kept.length) clean[key] = kept;
  }
  const current = ids.filter((id) => matches(config, id));
  return { current, removed, clean: current.length ? clean : null };
}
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
        ? method === "PUT" && path.startsWith("/api/me/endpoints/")
          ? "端点已被修改，请刷新后重试"
          : "已达数量上限"
        : res.status === 400
          ? "请检查名称、回调地址或工具选择"
          : "操作未完成，请刷新后检查登录状态",
    );
  return res.status === 204 ? null : res.json();
}
const keys = "/api/me/keys",
  endpoints = "/api/me/endpoints";
export async function account(root: HTMLElement) {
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
  const details = button("查看明细", (b) => {
    ledger.hidden = !ledger.hidden;
    b.textContent = ledger.hidden ? "查看明细" : "收起明细";
    b.setAttribute("aria-expanded", String(!ledger.hidden));
    if (!ledger.hidden) void loadLedger();
    else cancelRead(ledger);
  });
  details.setAttribute("aria-expanded", "false");
  balance.append(
    el("small", "个人余额"),
    row(total, details),
    el(
      "small",
      "免费额度用完后自动扣余额。公共 AI 池不足时，新推理可全额从余额支付。",
    ),
  );
  wallet.append(free, balance);
  const ledger = el("section");
  ledger.hidden = true;
  root.append(wallet, ledger);
  async function tick() {
    if (!me || !root.isConnected) return;
    if (Date.now() >= me.resetsAt) {
      const login = me.login;
      return readRegion(
        wallet,
        "刷新额度（当前为上次确认值）",
        async () => {
          await session();
          return me;
        },
        (next) => {
          if (!next || next.login !== login || next.status === "disabled") {
            root.replaceChildren();
            location.reload();
            return;
          }
          me = next;
          setTimeout(tick, 1000);
        },
        { slot: time, mini: true },
      );
    }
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
    setTimeout(tick, 1000);
  }
  await tick();
  function loadLedger() {
    return readRegion(
      ledger,
      "读取余额明细",
      () => api("/api/me/ledger"),
      (rows) => {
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
      },
      { skeleton: !ledger.childElementCount },
    );
  }
  const keyPanel = el("section"),
    endpointPanel = el("section"),
    safe = el("div"),
    secrets = el("div");
  const tabs = el("div", "", "tabs");
  const clients = el("section", "", "oauth-list"),
    grants = el("section", "", "oauth-list");
  clients.hidden = grants.hidden = true;
  root.append(tabs, safe, secrets, keyPanel, endpointPanel, clients, grants);
  function applications(confirmed = false) {
    return readRegion(
      grants,
      "读取授权应用",
      () => api("/api/me/grants"),
      renderGrants,
      { skeleton: !grants.childElementCount, confirmed },
    );
  }
  function renderGrants(list: any[]) {
    grants.replaceChildren(
      button("管理客户端", () => {
        grants.hidden = true;
        clients.hidden = false;
        void registrations();
      }),
      el(
        "p",
        list.length
          ? "撤销后，应用需要重新获得你的允许才能连接。"
          : "还没有授权应用。连接时，你可以先核对应用和返回域名。",
      ),
    );
    for (const app of list) {
      const item = row(
        el("bdi", app.name),
        el("strong", new URL(app.redirect_uri).host),
        el("code", app.resource),
        button(
          "撤销授权",
          async () => {
            await api("/api/me/grants/" + app.id, "DELETE");
            await applications(true);
          },
          "danger",
        ),
      );
      item.classList.add("item");
      grants.append(item);
    }
  }
  function registrations(confirmed = false) {
    return readRegion(
      clients,
      "读取客户端",
      () => api("/api/me/clients"),
      renderClients,
      { skeleton: !clients.childElementCount, confirmed },
    );
  }
  function renderClients(list: any[]) {
    const name = input("应用名称"),
      uri = input("回调地址", "", 2048),
      mode = el("div", "", "segments");
    let method = "client_secret_basic";
    segment(mode, ["机密", "公开"], "机密", (v) => {
      method = v === "公开" ? "none" : "client_secret_basic";
    });
    const add = button(
      "新建客户端",
      async () => {
        const result = await api("/api/me/clients", "POST", {
          client_name: name.value,
          redirect_uris: [uri.value.trim()],
          token_endpoint_auth_method: method,
        });
        if (result.client_secret) {
          const secret = vault(result.client_secret);
          $("strong", secret).textContent = "Client Secret · 仅显示一次";
          secrets.append(secret);
        }
        await registrations(true);
      },
      "primary",
    );
    add.disabled = list.length >= 20;
    const form = el("div", "", "oauth-form");
    const field = (text: string, node: HTMLElement) => {
      const label = el("label", text);
      label.append(node);
      return label;
    };
    form.append(
      field("应用名称", name),
      field("回调地址（Redirect URI）", uri),
      row(mode, el("small", "应用需要 Client Secret 时选机密")),
      add,
    );
    form.hidden = true;
    const toggle = button("＋ 新建客户端", (b) => {
      form.hidden = !form.hidden;
      b.textContent = form.hidden ? "＋ 新建客户端" : "收起";
      b.setAttribute("aria-expanded", String(!form.hidden));
      if (!form.hidden) name.focus();
    });
    toggle.setAttribute("aria-expanded", "false");
    clients.replaceChildren(toggle, form);
    for (const c of list) {
      const item = row(
        row(
          el("bdi", c.name),
          el("small", c.method === "none" ? "公开" : "机密"),
          el("code", JSON.parse(c.redirects).join("、")),
        ),
        row(
          el("small", "Client ID"),
          el("code", c.id),
          copy(el("button", "复制 ID"), () => c.id),
        ),
        confirmButton(
          "删除",
          async () => {
            await api("/api/me/clients/" + c.id, "DELETE");

            await registrations(true);
          },
          "删除并撤销授权？",
        ),
      );
      item.classList.add("item", "registration");
      clients.append(item);
    }
  }
  segment(tabs, ["API Key", "自定义端点", "已授权应用"], "API Key", (v) => {
    clients.hidden = true;
    grants.hidden = v !== "已授权应用";
    if (!grants.hidden) void applications();
    else cancelRead(grants);
    cancelRead(clients);
    keyPanel.hidden = v !== "API Key";
    endpointPanel.hidden = v !== "自定义端点";
  });
  endpointPanel.hidden = true;
  function showKeys(confirmed = false) {
    return readRegion(keyPanel, "读取 API Key", () => api(keys), renderKeys, {
      skeleton: !keyPanel.childElementCount,
      confirmed,
    });
  }
  function renderKeys(data: any[]) {
    const items = data.filter(
      (k: { revoked_at: number | null }) => !k.revoked_at,
    );
    const label = input("Key 标签");
    const create = button(
      "+ 新建 Key",
      async () => {
        const result = await api(keys, "POST", { label: label.value });
        safe.append(vault(result.key));
        await showKeys(true);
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
              await showKeys(true);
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

          await showKeys(true);
        }),
      );
      item.classList.add("item");
      keyPanel.append(item);
    }
  }
  function showEndpoints(confirmed = false) {
    return readRegion(
      endpointPanel,
      "读取自定义端点",
      () => Promise.all([api(endpoints), api("/api/services")]),
      renderEndpoints,
      { confirmed, skeleton: !endpointPanel.childElementCount },
    );
  }
  function renderEndpoints([items, states]: [any[], States]) {
    const add = el("button", "+ 新建端点", "primary");
    add.addEventListener("click", () => {
      add.disabled = true;
      edit({ name: "", config: {} });
    });
    add.disabled = items.length >= 10;
    const instructions = el("details", "", "fold");
    instructions.append(
      el("summary", "仅限本人连接"),
      el(
        "p",
        "使用 OAuth 登录或填写本人的 API Key。新增工具后，已连接的应用需要重新授权。",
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
        (b) => b.dataset.service!,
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
          await showEndpoints(true);
        },
        "primary",
      );
      submitOnEnter(title, save);
      const remove = confirmButton("删除", async () => {
        await api(path, "DELETE");
        await showEndpoints(true);
      });
      const { current, removed, clean } = cleanSelection(
        item.config,
        ids,
        services,
      );
      form.append(
        row(
          title,
          save,
          item.id
            ? remove
            : button("取消", () => {
                card.remove();
                add.disabled = false;
              }),
        ),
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
        const copyUrl = el("button", "复制地址", "soft");
        const open = button("接入", (b) => showDialog(dialog, b));
        copy(copyUrl, () => url);
        copyUrl.disabled = open.disabled = removed > 0 || !current.length;
        card.append(
          el("h3", item.name),
          el("p", [current.length + " 个工具", ...names].join(" · ")),
          row(copyUrl, open, toggle),
          dialog,
        );
      }
      if (item.id && (removed || !current.length)) {
        const warning = row(el("strong", "端点含失效工具，请先清理或编辑"));
        if (clean)
          warning.append(
            button("清理 " + removed + " 个失效工具", async () => {
              await api(path, "PUT", { name: item.name, config: clean });
              await showEndpoints(true);
            }),
          );
        else warning.append("无可用工具，请编辑重选，或删除后重建");
        warning.classList.add("warn");
        card.append(warning);
      }
      if (
        item.id &&
        current.some((id) => states[id.split(".")[0]]?.status === "maintenance")
      )
        card.append(el("p", "部分工具暂时维护中，恢复后可继续使用。", "warn"));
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
  else
    me = res.headers.get("content-type")?.includes("application/json")
      ? await res.json()
      : null;
}
