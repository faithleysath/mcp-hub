import { logs, usage, select } from "./reports";
import { settings, toggle } from "./services";
import {
  $,
  problem,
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
import { readRegion } from "./loading";
let me: { login: string; csrf: string } | null = null;
export async function api(path: string, method = "GET", body?: unknown) {
  const res = await fetch(path, {
    method,
    headers:
      method === "GET"
        ? {}
        : {
            "Content-Type":
              body instanceof File
                ? body.type || "application/octet-stream"
                : "application/json",
            "X-CSRF-Token": me!.csrf,
          },
    body: body instanceof File ? body : JSON.stringify(body),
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
  const space = el("div", "", "arrive");
  space.id = "space";
  const keyPanel = el("section"),
    safe = el("div"),
    secrets = el("div");
  const tabs = el("div", "", "tabs");
  const clients = el("section", "", "oauth-list"),
    grants = el("section", "", "oauth-list");
  const pair = el("div", "", "panel pair");
  root.append(tabs, space);
  let clock: number, poll: number;
  function stop() {
    clearInterval(clock);
    clearInterval(poll);
  }
  async function pairing() {
    const { expires_at } = await api("/api/me/pairing");
    if (!pair.isConnected) return;
    stop();
    const active = expires_at > Date.now(),
      desc = el("div"),
      note = el("p");
    const tick = () => {
      const secs = Math.max(0, Math.ceil((expires_at - Date.now()) / 1000));
      note.textContent = secs
        ? "等待连接 · 剩余 " +
          Math.floor(secs / 60) +
          ":" +
          String(secs % 60).padStart(2, "0")
        : "开启 10 分钟 · 仅限一次注册";
      if (active && !secs) {
        stop();
        pairing().catch(problem);
      }
    };
    desc.append(el("h2", "OAuth 配对窗口"), note);
    const line = row(
      desc,
      toggle("OAuth 配对窗口", active, async () => {
        stop();
        await api("/api/me/pairing", "PUT", { open: !active });
        await pairing();
      }),
    );
    line.classList.add("spread");
    pair.classList.toggle("active", active);
    pair.replaceChildren(line);
    if (active) {
      clock = setInterval(tick, 1000);
      poll = setInterval(() => pairing().catch(problem), 5000);
    }
    tick();
  }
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
      el("h2", "已授权应用", "group-title"),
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
        confirmButton("撤销授权", async () => {
          await api("/api/me/grants/" + app.id, "DELETE");
          await applications(true);
        }),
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
  const labels = ["调用日志", "上游用量与成本", "凭据与接入", "服务与配置"];
  async function show(v: string) {
    stop();
    safe.replaceChildren();
    secrets.replaceChildren();
    const section = el(
      "section",
      "",
      ["logs", "usage", "credentials", "settings"][labels.indexOf(v)],
    );
    space.replaceChildren(section);
    if (v === labels[2]) {
      section.append(
        pair,
        el("h2", "API Key", "group-title"),
        safe,
        keyPanel,
        grants,
        secrets,
        clients,
      );
      await Promise.all([
        pairing(),
        showKeys(),
        applications(),
        registrations(),
      ]);
      return;
    }
    section.append(el("p", "正在读取…"));
    await (v === labels[0] ? logs : v === labels[1] ? usage : settings)(
      section,
    );
  }
  const initial = location.hash === "#keys" ? labels[2] : labels[0];
  segment(tabs, labels, initial, show);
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
    const label = input("Key 标签"),
      role = select("Key 角色", [
        ["mcp", "普通 MCP"],
        ["debug", "只读调试"],
      ]);
    const create = button(
      "+ 新建 Key",
      async () => {
        const result = await api(keys, "POST", {
          label: label.value,
          role: role.value,
        });
        safe.append(vault(result.key));
        await showKeys(true);
      },
      "primary",
    );
    submitOnEnter(label, create);
    keyPanel.replaceChildren(
      row(el("small", items.length + " 把"), label, role, create),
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
        el(
          "code",
          (k.role === "debug" ? "mcp_dbg_" : "mcp_live_") + k.key_prefix + "…",
        ),
        el("span", k.role === "debug" ? "只读调试" : "普通 MCP", "tag"),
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
  await show(initial);
}
export async function session() {
  const res = await fetch("/api/me");
  if (res.ok) me = await res.json();
  else if (res.status !== 401) throw Error("账号加载失败");
  else me = null;
}
