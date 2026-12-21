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
  "tomato-novel": "番茄阅读",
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
  const wrap = el("section", "", "charts");
  const svg = (tag) =>
    document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [i, label] of ["请求", "错误 / 繁忙", "限速"].entries()) {
    const card = el("article"),
      plot = svg("svg"),
      values = entries.map(([, v]) => v[i]);
    const max = Math.max(1, ...values);
    plot.setAttribute("viewBox", "0 0 300 120");
    plot.setAttribute("role", "img");
    plot.setAttribute("aria-label", label + "趋势");
    values.forEach((v, j) => {
      const bar = svg("rect"),
        w = 300 / values.length,
        h = (115 * v) / max;
      for (const [k, value] of Object.entries({
        x: j * w,
        y: 120 - h,
        width: w - 2,
        height: h,
      }))
        bar.setAttribute(k, value);
      const title = svg("title");
      title.textContent = entries[j][0] + " · " + v;
      bar.append(title);
      plot.append(bar);
    });
    card.append(
      el("b", label),
      el("h2", values.reduce((a, b) => a + b, 0).toLocaleString()),
      plot,
      el(
        "small",
        entries.length
          ? String(entries[0][0]) + " → " + entries.at(-1)[0]
          : "暂无数据",
      ),
    );
    wrap.append(card);
  }
  return wrap;
}
async function overview(root) {
  let period = "24h",
    auth = "all",
    version = 0;
  const windows = row(),
    filters = row(),
    result = el("div");
  root.append(row(windows, filters), result);
  async function load() {
    const request = ++version;
    const { rows, used, cap } = await api(
      "overview?window=" + period + "&auth=" + auth,
    );
    if (version !== request) return;
    const meter = el("progress");
    meter.max = cap;
    meter.value = used;
    meter.setAttribute("aria-label", "今日 AI 用量");
    result.replaceChildren(
      chart(rows),
      el("h2", "今日 AI · " + used + " / " + cap + " Neurons"),
      meter,
    );
  }
  segment(windows, ["24h", "7d", "30d"], period, (v) => {
    period = v;
    return load();
  });
  segment(filters, ["全部", "匿名", "登录"], "全部", (v) => {
    auth = { 全部: "all", 匿名: "anon", 登录: "key" }[v];
    return load();
  });
  await load();
}
function step(label, value, max, change) {
  const range = el("input"),
    out = el("output", value);
  range.type = "range";
  range.min = 1;
  range.max = max;
  range.value = value;
  range.setAttribute("aria-label", label);
  function move(n) {
    range.value = n;
    out.textContent = range.value;
    change(+range.value);
  }
  range.addEventListener("input", () => move(range.value));
  const n = row(
    el("span", label),
    range,
    button("−", () => move(+range.value - 1)),
    out,
    button("+", () => move(+range.value + 1)),
  );
  n.classList.add("step");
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
  const editor = el("div"),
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
      editor.append(el("h2", "服务状态"));
      for (const [slug, label] of Object.entries(services)) {
        const state = config.services[slug] || { enabled: true };
        const toggle = button(label, (b) => {
          state.enabled = !state.enabled;
          b.setAttribute("aria-checked", state.enabled);
          config.services[slug] = state;
          changed();
        });
        toggle.setAttribute("role", "switch");
        toggle.setAttribute("aria-checked", state.enabled);
        const message = input("维护公告", state.maintenanceMessage, 240);
        message.addEventListener("input", () => {
          state.maintenanceMessage = message.value;
          config.services[slug] = state;
          changed();
        });
        editor.append(row(toggle, message));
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
        step(label + " / 分", v.minute, max, (n) => {
          v.minute = n;
          changed();
        }),
        step(label + " / 10s", v.burst, max === 30 ? 10 : max / 5, (n) => {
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
  if (access) {
    await admission(root);
    root.append(bar);
  }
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
  root.append(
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
    el("h2", "用户与 Key"),
    users,
  );
  await refresh();
}
async function audit(root) {
  const logs = await api("audit");
  if (!logs.length) root.append(el("p", "尚无变更"));
  for (const log of logs) {
    const card = el("article");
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
  概览: overview,
  限流与安全阀: (root) => settings(root, false),
  服务与准入: (root) => settings(root, true),
  审计日志: audit,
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
navigate("概览");
