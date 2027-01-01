import { $, all, el, copy, problem } from "./ui";
import {
  sheet,
  icon,
  box,
  action,
  state,
  labels,
  apiClient,
  type Api,
  type Service,
  type Tool,
} from "./ticket";
import { editor } from "./upstream-editor";
import { base } from "./connect";
import { inspector } from "./inspector";
import { toolSearch, highlight } from "./tool-search";
function poster(s: Service) {
  const cover =
    (
      {
        notion: "notebook",
        exa: "lens",
        linear: "tasks",
        figma: "design",
      } as Record<string, string>
    )[s.slug] ?? "plug";
  return $<HTMLTemplateElement>("#cover-" + cover).content.cloneNode(true);
}
function badge(s: Service) {
  const b = el("span", labels[state(s)], "tag status");
  b.dataset.state = state(s);
  return b;
}
function tile(s: Service) {
  const a = el("a", "", "tile");
  a.href = "/servers/" + s.slug;
  a.dataset.slug = s.slug;
  a.dataset.search = s.tool_search ?? "";
  a.append(
    poster(s),
    box(
      "caption",
      box("row", el("h2", s.name), badge(s), icon("up", 24)),
      el("p", s.summary),
      el("strong", s.count + " 个工具"),
    ),
  );
  return a;
}
function fold(title: string, cls = "fold") {
  const f = el("details", "", cls),
    head = el("summary", title);
  head.append(icon("plus", 18));
  f.append(head);
  return f;
}
function connect(s: Service) {
  const { page } = sheet("接入" + s.name),
    url = base + "/" + s.slug;
  const copyButton = copy(el("button", "", "icon"), () => url);
  copyButton.setAttribute("aria-label", "复制");
  copyButton.append(icon("copy"));
  const link = el("a", "首次连接请到「我的空间」开启配对窗口 ↗", "pairing");
  link.href = "/account";
  page.append(
    box("addr", el("code", url), copyButton),
    el("p", "将地址加入客户端，按提示完成授权。"),
    link,
  );
}
export function destructiveRisk(annotations: Tool["annotations"]) {
  return !annotations?.readOnlyHint && (annotations?.destructiveHint ?? true);
}
function tool(t: Tool, flag: boolean, open: () => void) {
  const row = el("details", "", "tool" + (flag ? " flagged" : "")),
    head = el("summary", "", "tool-title");
  const read = t.annotations?.readOnlyHint,
    risk = destructiveRisk(t.annotations),
    mode = el("span", read ? "只读" : "写入", risk ? "mode risk" : "mode");
  mode.prepend(icon(risk ? "risk" : read ? "eye" : "pen", 15));
  head.append(
    el("code", t.name),
    el("span", t.title ?? "", "zh"),
    mode,
    icon("plus"),
  );
  row.dataset.tool = t.name;
  const body = box("params", el("p", t.description ?? "", "brief"));
  if (flag) body.append(action("查看审核批注", open, "plain audit-link"));
  row.append(head, body);
  return row;
}
export function changedText(old: string, next: string, reason = "") {
  const quote = reason.match(/[“「"‘](.+?)[”」"’]/u)?.[1];
  if (quote && next.includes(quote) && !old.includes(quote)) {
    const i = next.indexOf(quote);
    return [next.slice(0, i), quote, next.slice(i + quote.length)] as const;
  }
  const a = Array.from(old),
    b = Array.from(next);
  let start = 0,
    end = 0;
  while (start < a.length && a[start] === b[start]) start++;
  while (
    end < Math.min(a.length, b.length) - start &&
    a.at(-1 - end) === b.at(-1 - end)
  )
    end++;
  return [
    b.slice(0, start).join(""),
    b.slice(start, b.length - end).join(""),
    b.slice(b.length - end).join(""),
  ] as const;
}
export function approvedLabel(s: Service) {
  return state(s) === "online" ? "线上生效" : "上次通过";
}
export function reviewFailure(s: Service) {
  if (s.last_sync_error === "SYNC_FAILED")
    return "同步失败，请检查连接后重新同步。";
  return (
    s.last_sync_error ||
    s.preflight_error ||
    s.report?.summary ||
    "请检查工具定义并重新同步。"
  );
}
function report(api: Api, s: Service, update: (s: Service) => void) {
  const { d, page, foot } = sheet(s.name + " 安全审核"),
    key = state(s),
    r = s.report;
  page.dataset.report = s.slug;
  const [glyph, title, reason] = {
    online: [
      "check",
      r?.manual_override ? "站长已手动放行" : "已通过",
      s.count + " 个工具可用",
    ],
    checking: ["sync", "审核中", "正在检查工具说明和访问范围。"],
    failed: [
      "risk",
      s.review_status === "review_error" ? "审核异常" : "审核未通过",
      reviewFailure(s),
    ],
    auth: [
      "person",
      s.auth_status === "pending" ? "等待授权" : "授权已过期",
      "重新授权后会同步工具并自动审核。",
    ],
    quota: [
      "lock",
      s.preflight_error ? "审核未通过" : "需要手动审核",
      s.preflight_error ?? "今天的自动审核次数已用完，手动审核通过后即可使用。",
    ],
    off: ["lock", "服务已停用", "启用后通过审核即可使用。"],
  }[key] as [string, string, string];
  const seal = el("span", "", key === "checking" ? "seal spinning" : "seal");
  seal.append(icon(glyph, 24));
  const summary = box("summary", seal, box("", el("h3", title)));
  summary.dataset.state = key;
  page.append(summary, el("p", reason, "reason"));
  if (r && reason !== r.summary) page.append(el("p", r.summary, "reason"));
  for (const f of r?.findings ?? [])
    page.append(
      box(
        "change",
        el(
          "strong",
          (f.severity === "block" ? "阻断" : "提醒") + " · " + f.tool,
        ),
        box("diff-line", f.reason),
      ),
    );
  const previous = new Map(s.approved?.tools.map((t) => [t.name, t])),
    latest = s.latest?.tools ?? [];
  const changes: string[] = [];
  for (const t of latest) {
    const old = previous.get(t.name);
    if (!old || old.description === t.description) {
      if (JSON.stringify(old) !== JSON.stringify(t))
        changes.push((old ? "变更 " : "新增 ") + t.name);
      continue;
    }
    const risk = r?.findings.find(
      (f) => f.tool === t.name && f.severity === "block",
    );
    const [prefix, change, suffix] = changedText(
      old.description ?? "",
      t.description ?? "",
      risk?.reason,
    );
    const sentence = el("span", prefix);
    if (change) sentence.append(el("mark", change));
    sentence.append(suffix);
    page.append(
      box(
        "change",
        box("row", el("strong", "工具说明变更"), el("code", t.name)),
        box("diff-line old", el("b", "−"), el("span", old.description ?? "")),
        box(risk ? "diff-line blocked" : "diff-line", el("b", "+"), sentence),
      ),
    );
  }
  if (s.latest)
    for (const name of previous.keys())
      if (!latest.some((t) => t.name === name)) changes.push("移除 " + name);
  if (changes.length)
    page.append(
      box(
        "change",
        el("strong", s.approved ? "工具变更" : "首次同步"),
        box(
          "diff-line",
          s.approved
            ? changes.join("、")
            : latest.length +
                " 个工具，包括 " +
                latest
                  .slice(0, 3)
                  .map((t) => t.name)
                  .join("、"),
        ),
      ),
    );
  const meta = fold("审核详情", "audit-meta"),
    list = el("dl");
  for (const [label, value] of Object.entries({
    触发方式: r?.manual_override
      ? "站长手动放行"
      : s.review_trigger === "manual"
        ? "手动审核"
        : "自动审核",
    当前指纹: s.latest_hash?.slice(0, 12),
    通过指纹: s.approved_hash?.slice(0, 12),
    风险等级: r?.risk_level,
    审核模型: r?.model,
    审核时间: s.reviewed_at ? new Date(s.reviewed_at).toLocaleString() : null,
  })) {
    if (value) list.append(el("dt", label), el("dd", value));
  }
  const send = async (path: string) => {
    const next = await api("/" + s.slug + "/" + path, "POST");
    update(next);
  };
  meta.append(list);
  if (!["checking", "off", "auth"].includes(key))
    meta.append(
      box(
        "row spread",
        action("同步工具", () => send("sync"), "plain", "sync", 16),
        ...(key === "online" ? [action("手动审核", () => send("review"))] : []),
      ),
    );
  page.append(meta);
  const reviewable = !!s.latest && !s.last_sync_error && !s.preflight_error;
  if (
    (key === "failed" || key === "quota") &&
    reviewable &&
    s.latest_hash &&
    ["rejected", "review_error", "quota_exceeded"].includes(s.review_status)
  ) {
    const row = box("row spread");
    const trust = action("信任并放行此版本", () => {
      retry.remove();
      meta.inert = true;
      const warning = el(
        "p",
        "放行后，助手可调用此版本的工具。请确认你信任上游及其工具说明。",
        "reason",
      );
      const cancel = action("取消", () => {
        foot.append(retry);
        meta.inert = false;
        warning.remove();
        row.replaceChildren(trust);
        trust.focus();
      });
      const confirm = action(
        "确认放行",
        async () => {
          const controls = Array.from(
            d.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"),
          );
          for (const control of controls) control.disabled = true;
          d.oncancel = (event) => event.preventDefault();
          confirm.textContent = "放行中…";
          try {
            const next = await api("/" + s.slug + "/override", "POST", {
              confirm: true,
              latest_hash: s.latest_hash,
              credential_epoch: s.credential_epoch,
            });
            update(next);
          } finally {
            if (confirm.isConnected) {
              for (const control of controls) control.disabled = false;
              d.oncancel = null;
              confirm.textContent = "确认放行";
            }
          }
        },
        "primary",
      );
      row.before(warning);
      row.replaceChildren(cancel, confirm);
      cancel.focus();
    });
    row.append(trust);
    page.append(row);
  }
  const retry = action(
    key === "off"
      ? "服务管理"
      : key === "auth"
        ? "重新授权"
        : key === "checking"
          ? "审核中"
          : key === "online"
            ? "接入服务"
            : reviewable
              ? "手动审核"
              : "同步工具",
    () =>
      key === "online"
        ? connect(s)
        : key === "auth" || key === "off"
          ? editor(api, s)
          : send(reviewable ? "review" : "sync"),
    "primary",
  );
  retry.disabled = key === "checking";
  foot.append(
    box(
      "meter",
      el("b", "今日自动审核 " + s.auto_review_count + "/10"),
      el("small", "手动审核不计次数"),
    ),
    retry,
  );
}
function detail(api: Api, initial: Service, wall: HTMLElement) {
  const search = $<HTMLInputElement>(".search input"),
    bar = $(".bar"),
    back = el("a", "服务目录", "crumb row");
  back.href = "/servers";
  back.prepend(icon("back", 18));
  search.placeholder = "按名称或用途查找";
  search.setAttribute("aria-label", search.placeholder);
  const count = el("small"),
    title = el("h2", "工具目录 ");
  title.append(count);
  $("h1", bar).replaceWith(title);
  const aside = el("aside"),
    section = el("section", "", "detail"),
    rows = box("");
  rows.id = "toolrows";
  section.append(aside, box("library", bar, rows));
  wall.replaceWith(back, section);
  const refreshSearch = toolSearch(rows);
  const version = box("version");
  rows.before(version);
  let timer: number;
  function render(s: Service) {
    clearTimeout(timer);
    document.title = s.name + " · 服务目录";
    const open = () => report(api, s, render);
    const review = action("", open, "review-badge");
    review.append(badge(s));
    review.title = "查看安全审核";
    review.setAttribute("aria-label", labels[state(s)] + "，查看安全审核");
    review.setAttribute("aria-haspopup", "dialog");
    const setup = action(
      "接入服务",
      () => connect(s),
      "primary",
      s.blocked ? "lock" : "plug",
    );
    setup.id = "connect";
    setup.disabled = !!s.blocked;
    const info = fold("MCP 说明"),
      limits = fold("使用限制");
    info.id = "instructions";
    limits.append(
      box(
        "instructions",
        "仅限本人授权的客户端使用。首次注册请到「我的空间」开启配对窗口。",
      ),
    );
    aside.replaceChildren(
      poster(s),
      box(
        "row spread identity-row",
        el("h1", s.name),
        box("state-slot", review),
      ),
      box(
        "topics",
        el("span", new URL(s.endpoint_url).hostname),
        el("span", s.auth_kind),
      ),
      el("p", s.summary),
      box(
        "row entry",
        setup,
        action("编辑服务", () => editor(api, s), "login edit", "pen", 17),
      ),
      box("notes", info, limits),
    );
    const pending =
      s.latest_hash !== s.approved_hash || s.review_status !== "approved";
    version.hidden = !pending;
    version.replaceChildren();
    const compare = box("compare");
    function display(latest: boolean) {
      const expanded =
        rows.querySelector<HTMLElement>(".tool[open]")?.dataset.tool;
      const snapshot = latest ? s.latest : s.approved;
      const tools = snapshot?.tools ?? [];
      info.replaceChildren(
        info.querySelector("summary")!,
        box(
          "instructions",
          latest ? s.instructions.latest : s.instructions.approved,
        ),
      );
      rows.replaceChildren(
        ...tools.map((t) =>
          tool(
            t,
            latest && !!s.report?.findings.some((f) => f.tool === t.name),
            open,
          ),
        ),
      );
      if (!tools.length)
        rows.append(
          box(
            "empty",
            s.last_sync_error || s.preflight_error
              ? "同步失败，请打开安全审核查看。"
              : "完成授权并同步后显示工具。",
          ),
        );
      rows.append(
        $<HTMLTemplateElement>("#platform-tools").content.cloneNode(true),
      );
      all("button", compare).forEach((b, i) =>
        b.setAttribute("aria-pressed", String(latest === (i === 1))),
      );
      refreshSearch();
      const reveal = inspector(rows, tools);
      if (expanded && tools.some((t) => t.name === expanded)) reveal(expanded);
    }
    if (pending) {
      if (s.approved && s.latest) {
        compare.setAttribute("role", "group");
        compare.setAttribute("aria-label", "查看工具版本");
        compare.append(
          action(approvedLabel(s), () => display(false), ""),
          action("最新抓取", () => display(true), ""),
        );
        version.append(compare);
      }
      version.append(
        el(
          "span",
          s.blocked
            ? "服务暂停调用，最新版本尚未通过审核。"
            : "最新版本尚未生效。",
          "change-hint",
        ),
      );
    }
    const target = location.hash.slice(1);
    const onlyLatest =
      s.latest?.tools.some((t) => t.name === target) &&
      !s.approved?.tools.some((t) => t.name === target);
    display(!s.approved || !pending || !!onlyLatest);
    if ($("#manage[open] [data-report]")) open();
    function poll() {
      api("/" + s.slug)
        .then((next) => {
          if (state(next) === "checking") timer = window.setTimeout(poll, 1500);
          else render(next);
        })
        .catch(problem);
    }
    if (state(s) === "checking") timer = window.setTimeout(poll, 1500);
  }
  render(initial);
}
export async function upstreams(wall: HTMLElement) {
  const slug = location.pathname.match(/^\/servers\/([a-z0-9-]+)$/)?.[1];
  const search = $<HTMLInputElement>(".search input"),
    clear = $(".clear-search"),
    nodes = all(".tile", wall);
  const phone = matchMedia("(width < 650px)"),
    tablet = matchMedia("(width < 980px)");
  const empty = box(
    "empty",
    "没有找到相关服务",
    action("清空搜索", () => clear.click()),
  );
  empty.prepend($<HTMLTemplateElement>("#bloom").content.cloneNode(true));
  empty.hidden = true;
  let add: HTMLButtonElement | undefined;
  function layout() {
    const q = search.value.trim().toLowerCase();
    clear.hidden = !q;
    const cols = Array.from(
      { length: phone.matches ? 1 : tablet.matches ? 2 : 3 },
      () => box("column"),
    );
    const cards = nodes.filter((n) => {
      n.querySelector(".match")?.remove();
      const matches = [n.textContent, n.dataset.slug, n.dataset.search]
        .join(" ")
        .toLowerCase()
        .includes(q);
      let marked = false;
      for (const label of all("h2,.caption p,.endpoint", n))
        marked = highlight(label, q) || marked;
      if (matches && q && !marked) {
        const hint = el("span", "", "match");
        const word =
          n.dataset.search
            ?.split(/\s+/)
            .find((w) => w.toLowerCase().includes(q)) ?? q;
        hint.textContent = word;
        highlight(hint, q);
        $(".caption", n).append(hint);
      }
      return matches;
    });
    empty.hidden = cards.length > 0;
    if (!q && add) cards.push(add);
    cards.forEach((card, i) => cols[i % cols.length]!.append(card));
    wall.replaceChildren(...cols);
  }
  if (!slug) {
    wall.after(empty);
    clear.onclick = () => {
      search.value = "";
      search.focus();
      layout();
    };
    search.oninput = layout;
    for (const mq of [phone, tablet]) mq.addEventListener("change", layout);
    layout();
  }
  addEventListener("pagehide", (e) => {
    if (e.persisted) document.body.hidden = true;
  });
  addEventListener("pageshow", (e) => {
    if (e.persisted) location.reload();
  });
  const me = await fetch("/api/me", { cache: "no-store" });
  if (!me.ok) return;
  const api = apiClient((await me.json()).csrf);
  if (slug) return detail(api, await api("/" + slug), wall);
  const count = nodes.length;
  add = action("接入外部服务", () => editor(api), "tile add", "plus", 23);
  add.setAttribute("aria-haspopup", "dialog");
  let lastList = "";
  async function refresh() {
    const list = await api<Service[]>();
    if (JSON.stringify(list) !== lastList) {
      lastList = JSON.stringify(list);
      nodes.splice(count, Infinity, ...list.map(tile));
      layout();
    }
    if (list.some((s) => state(s) === "checking"))
      window.setTimeout(() => refresh().catch(problem), 1500);
  }
  await refresh();
}
