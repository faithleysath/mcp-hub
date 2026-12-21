import {
  $,
  el,
  row,
  input,
  button,
  confirmButton,
  segment,
  problem,
  vault,
} from "./ui.js";
const services = {
  "tomato-novel": "番茄小说",
  bilibili: "哔哩哔哩",
  "netease-music": "网易云音乐",
};
const costly = [
  "bili_transcript",
  "bili_frames",
  "bili_overview",
  "get_chapter_digest",
  "get_chapter_digests",
];
const view = $("#view");
async function api(path, method = "GET", data = {}) {
  let res;
  try {
    res = await fetch("/api/admin/" + path, {
      method,
      redirect: "manual",
      headers: { "Content-Type": "application/json", "X-Admin-CSRF": "1" },
      body: method === "GET" ? undefined : JSON.stringify(data),
    });
    if (
      res.status === 403 ||
      res.status === 401 ||
      !res.status ||
      (res.ok && !res.headers.get("Content-Type")?.includes("application/json"))
    )
      throw Error();
  } catch {
    throw Error("Access 会话过期或网络中断，请刷新重新鉴权");
  }
  if (!res.ok)
    throw Error(
      res.status === 400
        ? "请检查输入范围"
        : res.status === 404
          ? "记录不存在或已撤销"
          : "服务暂不可用",
    );
  return res.json();
}
const svg = (tag) =>
  document.createElementNS("http://www.w3.org/2000/svg", tag);
function chart(rows) {
  const groups = new Map();
  for (const r of rows) {
    const bucket = groups.get(r.bucket) || [0, 0, 0];
    const n = Number(r.calls);
    bucket[0] += n;
    if (["error", "busy"].includes(r.group)) bucket[1] += n;
    if (r.group === "rate_limited") bucket[2] += n;
    groups.set(r.bucket, bucket);
  }
  const entries = Array.from(groups).sort(([a], [b]) =>
    String(a).localeCompare(String(b)),
  );

  const plot = svg("svg"),
    values = entries.map(([, v]) => v[0]),
    max = Math.max(1, ...values);
  plot.setAttribute("viewBox", "0 0 600 120");
  plot.setAttribute("preserveAspectRatio", "none");
  plot.setAttribute("role", "img");
  plot.setAttribute("aria-label", "请求趋势");
  values.forEach((v, i) => {
    const bar = svg("rect"),
      w = 600 / values.length,
      h = (118 * v) / max;
    for (const [k, value] of Object.entries({
      x: i * w,
      y: 120 - h,
      width: w * 0.79,
      height: h,
      rx: 4,
      tabindex: 0,
    }))
      bar.setAttribute(k, value);
    const tip = svg("title");
    tip.textContent = entries[i][0] + " · " + v + " 次";
    bar.append(tip);
    plot.append(bar);
  });
  const sum = (i) => entries.reduce((n, [, v]) => n + v[i], 0).toLocaleString();
  const metrics = row(
    el("b", sum(0)),
    el("span", "错误 / 繁忙 " + sum(1)),
    el("span", "限速 " + sum(2)),
  );
  metrics.className = "metrics";
  const graph = el("div", "", "graph");
  graph.append(plot);
  const axis = row(
    el("span", entries[0]?.[0] ?? "暂无数据"),
    el("span", entries.length > 1 ? entries.at(-1)[0] : ""),
  );
  axis.classList.add("spread", "axis");
  return [metrics, graph, axis];
}
function gauge(used, cap) {
  const card = el("section", "", "panel budget"),
    meter = el("div", "", "meter"),
    ring = svg("svg"),
    ratio = cap ? Math.min(1, used / cap) : 1;
  ring.setAttribute("viewBox", "0 0 216 120");
  for (const fill of [false, true]) {
    const arc = svg("path");
    arc.setAttribute("d", "M12 108a96 96 0 0 1 192 0");
    arc.setAttribute("pathLength", "100");
    if (fill) {
      arc.setAttribute("stroke", ratio === 1 ? "#d94e32" : "#ffbd26");
      arc.setAttribute("stroke-dasharray", ratio * 100 + " 100");
    }
    ring.append(arc);
  }
  meter.append(
    ring,
    el("b", Math.round(ratio * 100) + "%"),
    el("span", ratio === 1 ? "已熔断" : "今日已用"),
  );
  const head = row(
    el("h2", "AI 安全阀"),
    button("调整", () => $("#tabs").children[1].click(), "plain"),
  );
  head.classList.add("spread");
  card.append(
    head,
    meter,
    el("p", used.toLocaleString() + " / " + cap.toLocaleString() + " Neurons"),
  );
  return card;
}
async function overview(root) {
  let period = "24h",
    auth = "all",
    version = 0;
  const windows = el("div", "", "segments"),
    filters = el("div", "", "segments"),
    dash = el("div", "", "dash"),
    panel = el("section", "", "panel"),
    result = el("div");
  const head = row(el("h2", "请求量"), windows, filters);
  head.classList.add("spread");
  panel.append(head, result);
  dash.append(panel);
  root.append(dash);
  async function load() {
    const request = ++version;
    const { rows, used, cap } = await api(
      "overview?window=" + period + "&auth=" + auth,
    );
    if (version !== request) return;
    result.replaceChildren(...chart(rows));
    dash.replaceChildren(panel, gauge(used, cap));
  }
  segment(windows, ["24h", "7d", "30d"], period, (v) => {
    period = v;
    return load();
  });
  segment(filters, ["全部", "匿名", "登录"], "全部", (v) => {
    auth = { 全部: "all", 匿名: "anon", 登录: "key" }[v];
    return load();
  });

  await Promise.all([load(), settings(root, true)]);
}
function step(label, value, max, change) {
  const range = el("input"),
    out = el("input"),
    n = el("div", "", "slider");
  range.type = "range";
  out.type = "number";
  for (const item of [range, out]) {
    item.min = 1;
    item.max = max;
    item.value = value;
    item.required = true;
    item.setAttribute("aria-label", label);
    item.addEventListener("input", () => {
      if (item.validity.valid) move(item.value);
    });
  }
  out.addEventListener("change", () => move(out.value || range.value));
  function move(v) {
    range.value = v;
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
function fill(c) {
  for (const s of [...Object.keys(services), "hub"])
    c.anonymousByService[s] ??= { ...c.anonymous };
  for (const s of Object.keys(services))
    c.globalByService[s] ??= { minute: 600, burst: 120 };
  for (const name of costly) c.highCost[name] ??= { minute: 10, burst: 3 };
  return c;
}
let dirty = false;
addEventListener("beforeunload", (e) => {
  if (dirty) e.preventDefault();
});
async function settings(root, access) {
  let saved = await api("config"),
    config = structuredClone(saved);
  if (!access) fill(config);
  if (!root.isConnected) return;
  const editor = el("div", "", access ? "panel control" : "panel policies"),
    bar = row();
  root.append(editor, bar);
  bar.classList.add("dirty");
  function changed() {
    dirty =
      JSON.stringify(config) !==
      JSON.stringify(access ? saved : fill(structuredClone(saved)));
    bar.hidden = !dirty;
  }
  function restore(next) {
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
          restore(await api("config", "PUT", config));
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
    if (access) {
      const head = row(
        el("h2", "服务控制"),
        button(
          "调整限流",
          () => $("#tabs").children[1].click(),
          "soft compact",
        ),
      );
      head.classList.add("spread");
      editor.append(head);
      for (const [i, slug] of [
        "bilibili",
        "tomato-novel",
        "netease-music",
      ].entries()) {
        const state = config.services[slug] ?? { enabled: true };
        const link = el("a"),
          img = el("img", "", "poster" + i);
        img.src = "/files/" + i + ".svg";
        img.alt = "";
        link.href = "/servers/" + slug;
        link.append(img, services[slug], " ↗");
        const badge = el("span"),
          message = input("维护公告", state.maintenanceMessage, 240);
        function update() {
          toggle.setAttribute("aria-checked", !state.enabled);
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
          el("span", [15, 27, 9][i] + " 个工具"),
          badge,
          row(toggle, message),
        );
        editor.append(line);
      }
      return;
    }
    function preset(scale) {
      const c = fill({
        anonymous: { minute: 600, burst: 120 },
        user: { minute: 1200, burst: 240 },
        anonymousByService: {},
        globalByService: {},
        highCost: {},
        aiDailyNeuronsCap: scale < 1 ? 6000 : 9000,
        services: config.services,
      });
      for (const v of [
        c.anonymous,
        c.user,
        ...Object.values(c.anonymousByService),
        ...Object.values(c.globalByService),
        ...Object.values(c.highCost),
      ]) {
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
        confirmButton("恢复默认", async () =>
          restore(await api("config/reset", "POST")),
        ),
      ),
      el(
        "p",
        "hk-vps · 并发 3 / 每分钟 100 次 / 媒体 2 GiB 每日。恢复默认也会解除维护。",
      ),
    );
    function pair(label, v, max = 1500) {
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
      editor.append(card);
    }
    pair("全局匿名 IP", config.anonymous);
    pair("登录用户", config.user);
    for (const [s, label] of Object.entries({
      ...services,
      hub: "Code Mode",
    })) {
      pair(label + " · 匿名 IP", config.anonymousByService[s]);
      if (s !== "hub") pair(label + " · 全局", config.globalByService[s], 1200);
    }
    editor.append(
      el("h2", "AI 与媒体安全阀"),
      step("Neurons / 日", config.aiDailyNeuronsCap, 9000, (n) => {
        config.aiDailyNeuronsCap = n;
        changed();
      }),
    );
    for (const name of costly) pair(name, config.highCost[name], 30);
  }
  render();
}

async function admission(root) {
  const invites = el("div"),
    safe = el("div"),
    allow = el("div"),
    users = el("div");
  let maxUses = 1;
  const note = input("备注", "", 160),
    expiry = input("到期时间");
  expiry.type = "datetime-local";
  const login = input("GitHub 登录名", "", 39);
  async function refresh() {
    const [codes, names, people] = await Promise.all(
      ["invites", "allowlist", "users"].map((p) => api(p)),
    );
    function remove(label, path) {
      return confirmButton(label, async () => {
        await api(path, "DELETE");
        await refresh();
      });
    }
    invites.replaceChildren(
      ...codes
        .filter((c) => !c.revoked_at)
        .map((c) =>
          row(
            el("code", c.code_prefix + "…"),
            c.note,
            el("small", c.used_count + "/" + c.max_uses),
            c.expires_at ? new Date(c.expires_at).toLocaleString() : "长期",
            remove("撤销", "invites/" + c.code_hash),
          ),
        ),
    );
    allow.replaceChildren(
      ...names.map((n) =>
        row(
          "@" + n.github_login,
          n.note,
          remove("移除", "allowlist/" + n.github_login),
        ),
      ),
    );
    users.replaceChildren(
      ...people.map((u) => {
        const path = "users/" + u.id,
          active = u.status === "active";
        const toggle = button("@" + u.github_login, async () => {
          await api(path, "PATCH", { status: active ? "disabled" : "active" });
          await refresh();
        });
        toggle.setAttribute("role", "switch");
        toggle.setAttribute("aria-checked", active);
        const n = row(
          toggle,
          el(
            "span",
            { active: "已启用", pending: "待激活", disabled: "已封禁" }[
              u.status
            ],
            "pill",
          ),
          u.active_keys + " 把 Key · " + u.endpoints + " 个端点",
        );
        for (const k of JSON.parse(u.keys_json))
          n.append(remove("吊销 " + k.prefix, "keys/" + k.id));
        if (u.active_keys) n.append(remove("吊销全部 Key", path + "/keys"));
        return n;
      }),
    );
  }
  const people = el("section", "", "panel"),
    access = el("section", "", "panel");
  root.className = "dash people";
  people.append(el("h2", "成员与 API Key"), users);
  root.append(people, access);
  access.append(
    el("h2", "邀请码"),
    step("次数", 1, 100, (n) => (maxUses = n)),
    row(
      note,
      expiry,
      button(
        "生成邀请码",
        async () => {
          const data = await api("invites", "POST", {
            maxUses,
            note: note.value,
            expiresAt: expiry.value
              ? new Date(expiry.value).getTime()
              : undefined,
          });
          safe.append(vault(data.code));
          await refresh();
        },
        "primary",
      ),
    ),
    safe,
    invites,
    el("h2", "白名单"),
    row(
      login,
      button("添加", async () => {
        await api("allowlist", "POST", { login: login.value });
        login.value = "";
        await refresh();
      }),
    ),
    allow,
  );
  await refresh();
}
async function audit(root) {
  root.className = "panel";
  const logs = await api("audit");
  if (!logs.length) root.append(el("p", "尚无变更"));
  for (const log of logs) {
    const card = el("article", "", "record");
    card.append(
      el(
        "small",
        new Date(log.created_at).toLocaleString() + " · " + log.actor,
      ),
      el("h3", log.action + " · " + log.target),
      row(
        el("code", log.before_json || "—", "pill"),
        "→",
        el("code", log.after_json || "—", "pill"),
      ),
    );
    root.append(card);
  }
}
const pages = {
  运行监控: overview,
  限流与预算: (root) => settings(root, false),
  成员与密钥: admission,
  变更记录: audit,
};
function navigate(label) {
  const root = el("div");
  view.replaceChildren(root);
  segment($("#tabs"), Object.keys(pages), label, (next) => {
    if (dirty && next === label) return;
    if (dirty) {
      problem(Error("请先保存或撤销修改"));
      for (const b of $("#tabs").children)
        b.setAttribute("aria-pressed", b.textContent === label);
      return;
    }
    navigate(next);
  });
  pages[label](root).catch(problem);
}
navigate("运行监控");
