import {
  $,
  all,
  el,
  row,
  input,
  button,
  confirmButton,
  copy,
  segment,
  vault,
  problem,
  on,
} from "./ui.js";
const base = "https://mcp.isok.dev/mcp";
function connect(root, url, privateEndpoint = false) {
  let key = privateEndpoint,
    client = "✳ Claude";
  const address = $(".address", root),
    cmd = $(".command", root),
    slug = root.dataset.slug;
  const copyUrl = copy(el("button", "复制", "plain"), () =>
      privateEndpoint ? JSON.stringify(url) : url,
    ),
    copyCmd = copy(
      el("button", "复制", "plain"),
      () => $("code", cmd).textContent,
    );
  address.append(copyUrl);
  cmd.append(copyCmd);
  function render() {
    $("code", address).textContent = url;
    const header = key ? ' -H "Authorization: Bearer $MCP_HUB_API_KEY"' : "";
    const quoted = JSON.stringify(url);
    const commands = {
      "✳ Claude":
        "claude mcp add --transport http" +
        (key ? ' --header "Authorization: Bearer $MCP_HUB_API_KEY"' : "") +
        " " +
        slug +
        " " +
        quoted,
      "◩ Cursor": JSON.stringify({
        mcpServers: {
          [slug]: {
            url,
            ...(key
              ? { headers: { Authorization: "Bearer ${env:MCP_HUB_API_KEY}" } }
              : {}),
          },
        },
      }),
      "⌘ Codex":
        "codex mcp add " +
        slug +
        " --url " +
        quoted +
        (key ? " --bearer-token-env-var MCP_HUB_API_KEY" : ""),
      "› curl":
        "curl " +
        quoted +
        header +
        ` -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'`,
    };
    $("code", cmd).textContent = commands[client];
  }
  if (privateEndpoint) $(".auth", root).textContent = "仅本人 Key";
  else
    segment($(".auth", root), ["匿名", "带 Key"], "匿名", (v) => {
      key = v === "带 Key";
      render();
    });
  segment(
    $(".clients", root),
    ["✳ Claude", "◩ Cursor", "⌘ Codex", "› curl"],
    client,
    (v) => {
      client = v;
      render();
    },
  );
  render();
}
function matches(config, id) {
  return (
    ((!config.services && !config.tools) ||
      config.services?.includes(id.split(".")[0]) ||
      config.tools?.includes(id)) &&
    !config.exclude?.includes(id)
  );
}
function picker(root, config, states, update) {
  const selected = new Set();
  const groups = all("section", root).map((section) => {
    const slug = section.dataset.service,
      toggle = $("button", section),
      chips = all("[data-id]", section),
      ids = chips.map((b) => b.dataset.id);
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
        n + "/" + ids.length + (states[slug] ? " · 维护中" : "");
      toggle.setAttribute("aria-checked", n > 0);
      chips.forEach((b, i) =>
        b.setAttribute("aria-pressed", selected.has(ids[i])),
      );
    }
    update(selected.size ? { tools: [...selected] } : null);
  }
  paint();
}

async function market(states) {
  const grid = $("#wall"),
    search = $("input[type=search]"),
    detail = $(".detail");
  const nodes = all(grid ? ".tile" : ".tool");
  const empty = el("p", "没有匹配结果", "empty");
  (grid || $("#toolrows")).after(empty);
  let hot = false,
    tag = "全部";
  function layout() {
    const q = search.value.trim().toLowerCase();
    const visible = nodes.filter((n) => {
      const { tags = "", slug = "", search = "" } = n.dataset;
      n.hidden =
        !(tag === "全部" || tags.split(" ").includes(tag)) ||
        ![slug, tags, search, n.textContent]
          .join(" ")
          .toLowerCase()
          .includes(q);
      return !n.hidden;
    });
    empty.hidden = !!visible.length;
    if (!grid) return;
    if (hot) visible.sort((a, b) => b.dataset.count - a.dataset.count);
    const cols = Array.from(
      {
        length: innerWidth < 650 ? 1 : innerWidth < 980 ? 2 : 3,
      },
      () => el("div", "", "column"),
    );
    grid.replaceChildren(...cols);
    for (const n of visible)
      cols
        .reduce((a, b) => (a.offsetHeight <= b.offsetHeight ? a : b))
        .append(n);
  }
  search.addEventListener("input", layout);
  for (const n of grid ? nodes : [detail]) {
    const down = states[n.dataset.slug];
    if (!down) continue;
    const badge = $(".status", n);
    badge.className = "tag warn";
    badge.textContent = "维护";
    if (detail) {
      $("#connect").disabled = true;
      $("aside .warn").hidden = false;
      $("aside .warn").textContent = down.maintenanceMessage || "服务维护中";
    }
  }
  if (detail) {
    connect($(".connect"), base + "/" + detail.dataset.slug);
    on($("#connect"), () => $("#setup").showModal());
    layout();
    return;
  }
  segment($(".sort"), ["默认", "热度"], "默认", (v) => {
    hot = v === "热度";
    layout();
  });
  segment(
    $(".tags"),
    all(".tags button").map((b) => b.textContent),
    tag,
    (v) => {
      tag = v;
      layout();
    },
  );
  addEventListener("resize", layout);
  layout();
  const counts = await api("/api/usage");
  for (const n of nodes) {
    const count = Object.values(counts[n.dataset.slug] || {}).reduce(
      (a, b) => a + Number(b),
      0,
    );
    n.dataset.count = count;
    if (count)
      $(".heat", n).textContent = " · 7d " + count.toLocaleString() + " 次";
  }
  layout();
}
const box = document.querySelector("#feedback");
if (box) {
  const form = box.querySelector("form"),
    send = form.querySelector("button"),
    output = form.querySelector("output");
  function count() {
    const { summary, detail } = form.elements;
    const n = Array.from(summary.value + detail.value).length;
    form.querySelector("#counter").textContent = n + " / 600";
    detail.setCustomValidity(n > 600 || n < 12 ? "正文合计 12–600 字" : "");
  }
  form.addEventListener("input", count);
  count();
  let token = "",
    widget;
  const clear = () => {
    token = "";
    send.disabled = true;
  };
  function expand() {
    if (location.hash === "#feedback" && !box.open) box.showModal();
  }
  addEventListener("hashchange", expand);
  document
    .querySelector(".inbox")
    .addEventListener("click", () => box.showModal());
  box.addEventListener("toggle", () => {
    if (!box.open) return;
    const quota = document.querySelector("#quota");
    fetch("/api/feedback/quota")
      .then((r) => r.json())
      .then((q) => {
        quota.textContent = Number.isInteger(q.ai)
          ? "审校 " + q.ai + " · 工单 " + q.issues
          : "额度暂不可用";
      })
      .catch(() => (quota.textContent = "额度暂不可用"));
    if (document.querySelector("#turnstile")) return;
    const script = document.createElement("script");
    script.id = "turnstile";
    script.src =
      "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    script.onerror = () =>
      (output.textContent = "验证组件加载失败，请刷新重试。");
    script.onload = () => {
      widget = turnstile.render("#challenge", {
        sitekey: "0x4AAAAAAG3bnXcGNc081v37",
        size: "flexible",
        callback: (value) => {
          token = value;
          send.disabled = false;
        },
        "expired-callback": clear,
        "error-callback": () => {
          clear();
          output.textContent = "验证失败，请刷新重试。";
        },
      });
    };
    document.head.append(script);
  });
  expand();
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!token) return;
    send.disabled = true;
    output.textContent = "正在审校…";
    try {
      const { service, kind, summary, detail } = form.elements;
      const res = await fetch("/api/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token,
          service: service.value,
          feedback: {
            kind: kind.value,
            summary: summary.value,
            detail: detail.value,
          },
        }),
      });
      const data = await res.json();
      output.textContent = data.message;
      if (data.number) {
        const a = document.createElement("a");
        a.href = data.url;
        a.textContent = " 查看 Issue ↗";
        output.append(a);
        form.reset();
        count();
      }
    } catch {
      output.textContent = "提交状态未知，请先查看 GitHub，避免重复提交。";
    } finally {
      clear();
      turnstile.reset(widget);
    }
  });
}

let me;
async function api(path, method = "GET", body) {
  const res = await fetch(path, {
    method,
    headers:
      method === "GET"
        ? {}
        : { "Content-Type": "application/json", "X-CSRF-Token": me.csrf },
    body: JSON.stringify(body),
  });
  if (!res.ok)
    throw Error(
      res.status === 409
        ? "已达数量上限"
        : res.status === 400
          ? "请检查名称、邀请码或工具选择"
          : "操作未完成，请刷新后检查登录状态",
    );
  return res.status === 204 ? null : res.json();
}
const keys = "/api/me/keys",
  endpoints = "/api/me/endpoints";
async function account(root, states) {
  root.replaceChildren();
  if (!me) {
    const link = el("a", "使用 GitHub 登录", "primary");
    link.href = "/auth/github";
    const cat = el("img");
    cat.src = "/cat.svg";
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
      $("template#sticker").content.cloneNode(true),
      el("h1", "我的空间"),
      el("strong", "@" + me.login),
      button("退出", async () => {
        await api("/auth/logout", "POST");

        location.reload();
      }),
    ),
  );
  if (me.status === "pending") {
    const code = input("粘贴邀请码", "", 256),
      activate = button(
        "激活",
        async () => {
          await api("/api/me/activate", "POST", { code: code.value.trim() });
          location.reload();
        },
        "primary",
      );
    code.addEventListener("paste", () =>
      setTimeout(() => {
        if (code.value.trim()) activate.click();
      }, 0),
    );
    const card = row(el("h1", "激活账号"), code, activate);
    card.classList.add("center");
    root.append(card);
    return;
  }
  const keyPanel = el("section"),
    endpointPanel = el("section"),
    safe = el("div");
  const tabs = el("div", "", "tabs");
  root.append(tabs, safe, keyPanel, endpointPanel);
  segment(tabs, ["API Key", "自定义端点"], "API Key", (v) => {
    keyPanel.hidden = v !== "API Key";
    endpointPanel.hidden = !keyPanel.hidden;
  });
  endpointPanel.hidden = true;
  async function showKeys() {
    const items = (await api(keys)).filter((k) => !k.revoked_at);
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
    create.disabled = items.length >= 5;
    keyPanel.replaceChildren(
      row(el("small", items.length + " / 5"), label, create),
    );
    keyPanel.append(el("p", "请求头 X-API-Key · 明文仅显示一次"));
    for (const k of items) {
      const path = keys + "/" + k.id;
      const name = button(k.label + " ✎", () => {
        const field = input("Key 标签", k.label);
        const edit = row(
          field,
          button("保存", async () => {
            await api(path, "PATCH", { label: field.value });
            await showKeys();
          }),
          button("取消", () => edit.replaceWith(name)),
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
    endpointPanel.replaceChildren(
      row(el("small", items.length + " / 10"), add),
      el("p", "Code Mode · 仅限本人的 API Key。"),
    );
    for (const item of items) edit(item);
    function edit(item) {
      const path = endpoints + "/" + item.id,
        card = el("article", "", "panel"),
        title = input("端点名称", item.name);
      const fragment = $("#editor").content.cloneNode(true);
      if (item.id)
        connect($(".connect", fragment), base + "/c/" + item.id, true);
      else $(".connect", fragment).remove();
      const selector = $(".picker", fragment),
        details = el("details");
      const ids = all("[data-id]", selector).map((b) => b.dataset.id);
      const services = all("[data-service]", selector).map(
        (b) => b.dataset.service,
      );
      let config;
      picker(selector, item.config, states, (v) => (config = v));
      details.open = !item.id;
      details.append(el("summary", "选择工具  +"), selector);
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
      const remove = confirmButton("删除", async () => {
        await api(path, "DELETE");
        await showEndpoints();
      });
      card.append(
        row(title, save, item.id ? remove : button("取消", showEndpoints)),
        fragment,
      );
      const current = ids.filter((id) => matches(item.config, id));
      const valid = current.filter((id) => !states[id.split(".")[0]]);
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
      card.append(details);
      if (item.id) endpointPanel.append(card);
      else {
        add.parentNode.after(card);
        title.focus();
      }
    }
  }
  await Promise.all([showKeys(), showEndpoints()]);
}
async function session() {
  const res = await fetch("/api/me");
  if (res.ok) me = await res.json();
  else if (res.status !== 401) throw Error("账号加载失败");
  else if (res.headers.get("content-type")?.includes("application/json"))
    me = await res.json();
}

async function init() {
  for (const b of all(".copy"))
    copy(b, () => $("code", b.parentNode).textContent);
  for (const b of all(".close")) on(b, () => b.closest("dialog").close());
  if ($("#guide")) on($("#guide"), () => $("#help").showModal());
  const states = await api("/api/services");
  if ($("#guide")) {
    const online = all(".flower").filter(
      (a) => !states[a.pathname.split("/").pop()],
    );
    $("#online").textContent = online.length;
    $("#total").textContent = online.reduce(
      (sum, a) => sum + Number(a.dataset.count),
      0,
    );
  }
  if ($("#wall,.detail")) await market(states);
  if ($("#account")) {
    await session();
    await account($("#account"), states);
  }
}
addEventListener("pageshow", (e) => {
  if (e.persisted) location.reload();
});
init().catch(problem);
