import {
  $,
  copy,
  el,
  row,
  input,
  button,
  confirmButton,
  segment,
  vault,
  submitOnEnter,
} from "./ui.js";
import { readRegion, cancelRead } from "./loading";
let me: { login: string; csrf: string } | null = null;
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
      res.status === 400
        ? "请检查名称或回调地址"
        : "操作未完成，请刷新后检查登录状态",
    );
  return res.status === 204 ? null : res.json();
}
const keys = "/api/me/keys";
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
  const keyPanel = el("section"),
    safe = el("div"),
    secrets = el("div");
  const tabs = el("div", "", "tabs");
  const clients = el("section", "", "oauth-list"),
    grants = el("section", "", "oauth-list");
  clients.hidden = grants.hidden = true;
  root.append(tabs, safe, secrets, keyPanel, clients, grants);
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
  segment(tabs, ["API Key", "已授权应用"], "API Key", (v) => {
    clients.hidden = true;
    grants.hidden = v !== "已授权应用";
    if (!grants.hidden) void applications();
    else cancelRead(grants);
    cancelRead(clients);
    keyPanel.hidden = v !== "API Key";
  });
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
    keyPanel.replaceChildren(
      row(el("small", items.length + " 把"), label, create),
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
  await showKeys();
}
export async function session() {
  const res = await fetch("/api/me");
  if (res.ok) me = await res.json();
  else if (res.status !== 401) throw Error("账号加载失败");
  else me = null;
}
