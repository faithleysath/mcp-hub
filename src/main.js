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
function connect(root, initial, privateEndpoint = false) {
  let url = initial,
    key = privateEndpoint,
    client = "✳ Claude";
  const address = $(".address", root),
    cmd = $(".command", root),
    slug = root.dataset.slug;
  const copyUrl = copy(el("button", "复制地址", "primary"), () => url),
    copyCmd = copy(el("button", "复制命令"), () => $("code", cmd).textContent);
  address.append(copyUrl);
  cmd.append(copyCmd);
  function render() {
    $("code", address).textContent = url || "请至少选择一个工具";
    copyUrl.disabled = copyCmd.disabled = !url;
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
    $("code", cmd).textContent = url ? commands[client] : "";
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
  return (value) => {
    url = value;
    render();
  };
}
function matches(config, id) {
  return (
    ((!config.services && !config.tools) ||
      config.services?.includes(id.split(".")[0]) ||
      config.tools?.includes(id)) &&
    !config.exclude?.includes(id)
  );
}
function query(config) {
  return Object.entries(config)
    .map(([k, v]) => k + "=" + v.join(","))
    .join("&");
}
// For each service either include it and subtract exceptions, or list individual tools.
function compact(groups, selected) {
  const missing = groups
    .flatMap((g) => g.ids)
    .filter((id) => !selected.has(id));
  let best = missing.length ? { exclude: missing } : {};
  for (let mask = 0; mask < 2 ** groups.length; mask++) {
    const services = [],
      tools = [],
      exclude = [];
    groups.forEach(({ slug, ids }, i) => {
      if (mask & (1 << i)) {
        services.push(slug);
        exclude.push(...ids.filter((x) => !selected.has(x)));
      } else tools.push(...ids.filter((x) => selected.has(x)));
    });
    const option = {
      ...(services.length && { services }),
      ...(tools.length && { tools }),
      ...(exclude.length && { exclude }),
    };
    if (query(option).length < query(best).length) best = option;
  }
  return best;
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
    update(selected.size ? compact(groups, selected) : null);
  }
  paint();
  return paint;
}
async function market(states) {
  const grid = $(".cards"),
    search = $("input[type=search]"),
    tools = $(".tools");
  if (!grid && !tools) return;
  const nodes = all(grid ? ".cards article" : ".tool");
  let hot = false,
    tag = "全部";
  const empty = el("p", "没有匹配结果");
  (grid || tools).after(empty);
  function layout() {
    const q = search.value.trim().toLowerCase();
    const visible = nodes.filter((n) => {
      const tags = (n.dataset.tags || "").split(" ");
      const show =
        (tag === "全部" || tags.includes(tag)) &&
        [
          n.dataset.slug,
          n.dataset.tool,
          grid ? n.textContent : $("summary", n).textContent,
          ...tags,
        ]
          .join(" ")
          .toLowerCase()
          .includes(q);
      n.hidden = !show;
      return show;
    });
    empty.hidden = visible.length !== 0;
    if (!grid) return;
    if (hot) visible.sort((a, b) => b.dataset.count - a.dataset.count);
    const cols = Array.from(
      { length: innerWidth >= 1040 ? 3 : innerWidth >= 690 ? 2 : 1 },
      () => el("div", "", "column"),
    );
    visible.forEach((n, i) => cols[i % cols.length].append(n));
    grid.replaceChildren(...cols);
  }
  search.addEventListener("input", layout);
  if (grid) {
    all("article").forEach((n) => {
      copy($("button", n), () => $("button", n).dataset.url);
      const down = states[n.dataset.slug];
      $(".dot", n).classList.toggle("down", !!down);
      $(".dot", n).title = down ? "维护中" : "运行中";
    });
    segment($(".sort"), ["热度", "默认"], "默认", (v) => {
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
  } else {
    const message = states[tools.dataset.service];
    if (message) {
      $(".warn").hidden = false;
      $(".warn").textContent = message.maintenanceMessage || "服务维护中";
    }
  }
  layout();
  const res = await fetch("/api/usage");
  if (!res.ok) return;
  const counts = await res.json();
  for (const n of nodes) {
    const count = grid
      ? Object.values(counts[n.dataset.slug] || {}).reduce((a, b) => a + b, 0)
      : counts[tools.dataset.service]?.[n.dataset.tool];
    n.dataset.count = count || 0;
    if (count)
      $(".heat", n).textContent = "7d · " + count.toLocaleString() + " 次";
  }
  if (hot) layout();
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
    if (location.hash === "#feedback") box.open = true;
  }
  addEventListener("hashchange", expand);
  document
    .querySelector(".inbox")
    .addEventListener("click", () => (box.open = true));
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
  endpoints = "/api/me/endpoints",
  draft = "hub-draft";
function home(states, session) {
  const root = $("#save"),
    name = input("端点名称"),
    setUrl = connect($(".connect"), base);
  let config;
  const save = button(
    "存为我的端点",
    async () => {
      if (!config) throw Error("请先选择工具");
      if (!name.value.trim()) {
        name.hidden = false;
        name.focus();
        return;
      }
      await session;
      if (me?.status === "disabled") throw Error("账号已停用");
      const body = { name: name.value.trim(), config };
      if (me?.status === "active") {
        await api(endpoints, "POST", body);
        location.assign("/account");
      } else {
        sessionStorage.setItem(draft, JSON.stringify(body));
        location.assign(me ? "/account" : "/auth/github");
      }
    },
    "primary",
  );
  name.hidden = true;
  root.append(name, save);
  return picker($(".picker"), {}, states, (value) => {
    config = value;
    save.disabled = !value;
    const params = value && query(value);
    setUrl(value ? base + (params ? "?" + params : "") : "");
  });
}
async function account(root, states) {
  root.replaceChildren();
  if (!me) {
    const link = el("a", "使用 GitHub 登录", "primary");
    link.href = "/auth/github";
    const card = row(el("h1", "账号 / Key"), link);
    card.classList.add("center");
    root.append(card);
    return;
  }
  if (me.status === "disabled") {
    root.append(el("h1", "账号已停用，请联系管理员"));
    return;
  }
  root.append(
    row(
      el("strong", "@" + me.login),
      button("退出", async () => {
        await api("/auth/logout", "POST");
        sessionStorage.removeItem(draft);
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
  const pending = sessionStorage.getItem(draft);
  if (pending) {
    await api(endpoints, "POST", JSON.parse(pending))
      .then(() => sessionStorage.removeItem(draft))
      .catch((e) => {
        root.append(
          row(
            el("span", e.message),
            button("放弃暂存端点", () => {
              sessionStorage.removeItem(draft);
              location.reload();
            }),
          ),
        );
      });
  }
  const keyPanel = el("section"),
    endpointPanel = el("section"),
    safe = el("div");
  root.append(safe, keyPanel, endpointPanel);
  async function showKeys() {
    const items = (await api(keys)).filter((k) => !k.revoked_at);
    const label = input("Key 标签");
    const create = button(
      "新建",
      async () => {
        const result = await api(keys, "POST", { label: label.value });
        safe.append(vault(result.key));
        await showKeys();
      },
      "primary",
    );
    create.disabled = items.length >= 5;
    keyPanel.replaceChildren(
      row(el("h2", "🔑 API Keys · " + items.length + "/5"), label, create),
    );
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
    const add = el("a", "新建端点 →");
    add.href = "/";
    endpointPanel.replaceChildren(
      row(el("h2", "✦ 我的 Code Mode 端点 · " + items.length + "/10"), add),
    );
    for (const item of items) {
      const path = endpoints + "/" + item.id,
        card = el("article"),
        title = input("端点名称", item.name);
      const fragment = $("template").content.cloneNode(true);
      connect($(".connect", fragment), base + "/c/" + item.id, true);
      const selector = $(".picker", fragment),
        details = el("details");
      const ids = all("[data-id]", selector).map((b) => b.dataset.id);
      const services = all("[data-service]", selector).map(
        (b) => b.dataset.service,
      );
      let config;
      picker(selector, item.config, states, (v) => (config = v));
      details.append(el("summary", "编辑工具"), selector);
      const save = button(
        "保存",
        async () => {
          if (!config) throw Error("请至少选择一个工具");
          await api(path, "PUT", { name: title.value, config });
          await showEndpoints();
        },
        "primary",
      );
      const remove = confirmButton("删除", async () => {
        await api(path, "DELETE");
        await showEndpoints();
      });
      card.append(row(title, save, remove), fragment);
      const current = ids.filter((id) => matches(item.config, id));
      const valid = current.filter((id) => !states[id.split(".")[0]]);
      if (
        !current.length ||
        valid.length !== current.length ||
        item.config.services?.some((s) => !services.includes(s)) ||
        [...(item.config.tools || []), ...(item.config.exclude || [])].some(
          (id) => !ids.includes(id),
        )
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
      endpointPanel.append(card);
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
  if (!$("#save,#account,.cards,.tools")) return;
  const states = {};
  const status = api("/api/services")
    .then((data) => Object.assign(states, data))
    .catch(problem);
  if ($("#save")) {
    const login = session();
    const repaint = home(states, login);
    await Promise.all([login, status.then(repaint)]);
    return;
  }
  if ($(".tools"))
    connect($(".connect"), base + "/" + $(".tools").dataset.service);
  if ($(".tools,.cards")) {
    await status;
    return market(states);
  }
  await Promise.all([status, session()]);
  await account($("#account"), states);
}
init().catch(problem);
