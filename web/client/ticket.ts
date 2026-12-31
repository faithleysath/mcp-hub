import { $, el, showDialog } from "./ui";
const paths: Record<string, string> = {
  arrow: "M3 12h18m-7-7 7 7-7 7",
  up: "M5 19 19 5M6 5h13v13",
  back: "M21 12H3m7-7-7 7 7 7",
  copy: "M9 8h10q2 0 2 2v10q0 2-2 2H9q-2 0-2-2V10q0-2 2-2ZM16 5V4q0-2-2-2H5Q3 2 3 4v11q0 2 2 2",
  x: "M5 5l14 14M19 5 5 19",
  plus: "M4 12h16M12 4v16",
  search: "M17 10a7 7 0 1 0-14 0 7 7 0 0 0 14 0zm-2 5 6 6",
  person: "M16 7a4 4 0 1 0-8 0 4 4 0 1 0 8 0M4 21a8 7 0 0 1 16 0",
  plug: "M5 8h14v3a7 7 0 0 1-14 0zM9 8V2m6 6V2m-3 16v4",
  eye: "M2 12Q12-4 22 12Q12 28 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0",
  pen: "M4 16 17 3q1-1 3 1t1 3L8 20l-5 1zM15 5l4 4",
  risk: "M10.4 4q1.6-3 3.2 0l8.4 15q1 2-1 2H3q-2 0-1-2ZM12 9v4m0 3v.2",
  down: "M5 9l7 7 7-7",

  check: "M4 13l5 5L20 6",
  sync: "M4 10a8 8 0 0 1 14-4l2 3m0-6v6h-6m6 5a8 8 0 0 1-14 4l-2-3m0 6v-6h6",
  lock: "M6 10h12q2 0 2 2v8H4v-8q0-2 2-2ZM8 10V7a4 4 0 0 1 8 0v3",
};

export function icon(name: string, n = 20) {
  const ns = "http://www.w3.org/2000/svg",
    svg = document.createElementNS(ns, "svg"),
    path = document.createElementNS(ns, "path");
  for (const [k, v] of Object.entries({
    "aria-hidden": "true",
    width: String(n),
    height: String(n),
    viewBox: "0 0 24 24",
    stroke: "currentColor",
    "stroke-width": "1.9",
    fill: "none",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
  }))
    svg.setAttribute(k, v);
  path.setAttribute("d", paths[name]!);
  svg.append(path);
  return svg;
}
export type Tool = {
  name: string;
  title?: string;
  description?: string;
  annotations?: { readOnlyHint: boolean; destructiveHint: boolean };
  inputSchema: object;
  outputSchema?: object;
};
type Snapshot = { instructions?: string; tools: Tool[] };
export type Service = {
  name: string;
  slug: string;
  summary: string;
  count: number;
  tool_search?: string;
  enabled: boolean;
  auth_kind: string;
  auth_status: string;
  review_status: string;
  blocked: string | null;
  auto_review_count: number;
  last_sync_error: string | null;
  preflight_error: string | null;
  endpoint_url: string;
  public_headers: Record<string, string>;
  secret_keys: string[];
  latest: Snapshot | null;
  approved: Snapshot | null;
  latest_hash: string | null;
  credential_epoch: number;
  approved_hash: string | null;
  review_trigger: string;
  reviewed_at: number | null;
  report: {
    summary: string;
    manual_override?: boolean;
    model?: string;
    risk_level?: string;
    findings: {
      tool: string;
      severity: string;
      category: string;
      reason: string;
    }[];
  } | null;
};
export function state(s: Service) {
  if (!s.enabled) return "off";
  if (s.auth_status !== "ready") return "auth";
  if (!s.blocked) return "online";
  if (s.review_status === "reviewing") return "checking";
  if (s.review_status === "quota_exceeded") return "quota";
  return "failed";
}
export const labels = {
  off: "已停用",
  auth: "待授权",
  online: "在线",
  checking: "审核中",
  quota: "待审",
  failed: "未通过",
};
export function apiClient(csrf: string) {
  return async function request<T = Service>(
    path = "",
    method = "GET",
    body?: unknown,
  ): Promise<T> {
    const res = await fetch("/api/me/upstreams" + path, {
      method,
      headers: { "X-CSRF-Token": csrf, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : null,
      signal: AbortSignal.timeout(60000),
    });
    if (!res.ok) {
      const detail = await res.json().catch(() => null);
      if (typeof detail?.reason === "string") throw Error(detail.reason);
      throw Error(
        res.status === 409
          ? "服务标识已存在或配置已更新，请检查后再试。"
          : "操作失败，请检查服务地址、认证信息与服务状态。",
      );
    }
    if (res.status === 204) return JSON.parse("null");
    return res.json();
  };
}
export type Api = ReturnType<typeof apiClient>;
export function box(cls: string, ...children: (Node | string)[]) {
  const node = el("div", "", cls);
  node.append(...children);
  return node;
}
export function action(
  label: string,
  fn: () => unknown,
  cls = "plain",
  glyph?: string,
  n = 18,
) {
  const b = el("button", label, cls);
  b.type = "button";
  if (glyph) b.prepend(icon(glyph, n));
  b.onclick = async () => {
    b.disabled = true;
    try {
      await fn();
    } catch (err) {
      feedback(err);
    } finally {
      b.disabled = false;
    }
  };
  return b;
}
export function feedback(err: unknown) {
  const dialog = $("#manage"),
    message = $(".feedback:last-child", dialog) ?? box("feedback");
  if (!message.isConnected) dialog.append(message);
  message.setAttribute("role", "alert");
  message.textContent =
    err instanceof Error ? err.message : "操作失败，请重试。";
}
export function sheet(title: string, step = "") {
  let d = $<HTMLDialogElement>("#manage");
  if (!d) {
    d = el("dialog", "", "upstream");
    d.id = "manage";
    d.setAttribute("aria-labelledby", "manage-title");
    document.body.append(d);
    d.addEventListener("close", () => {
      if (!d.open) {
        d.oncancel = null;
        d.replaceChildren();
      }
    });
  }
  d.oncancel = null;
  const close = action("", () => d.requestClose(), "icon close", "x", 20);
  close.setAttribute("aria-label", "关闭");
  const h = el("h2", title);
  h.id = "manage-title";
  h.tabIndex = -1;
  const top = box("topline", h);
  if (step) top.append(el("small", step));
  top.append(close);
  const page = box("page"),
    foot = box("foot"),
    ticket = el("section", "", "ticket");
  ticket.append(page, box("seam"), foot);
  d.replaceChildren(top, ticket);
  if (!d.open)
    showDialog(
      d,
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : document.body,
      () => d.requestClose(),
    );
  h.focus();
  return { d, page, foot };
}
