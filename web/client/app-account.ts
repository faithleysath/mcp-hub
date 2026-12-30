import { $, all, el, showDialog } from "./ui.js";
import { renderQrSvg } from "./app-qr";
import {
  initialQrState,
  reduceQr,
  type QrEvent,
  type QrFlowState,
} from "./app-account-qr-state";

import type {
  AppLoginMethod as LoginMethod,
  SafeAccountDto as SafeAccount,
  AppStatusDto as StatusDto,
  QrStartDto,
  QrPollDto,
  SmsStartDto,
  DisconnectDto,
  ChallengeResult,
} from "../../shared/app-account-types";
type Mode = "loading" | "guest" | "disconnected" | "pending" | "connected";
type Stage = "waiting" | "scanned" | "expired" | "failed" | "checking";

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const LABELS: Record<LoginMethod, string> = {
  qr: "扫码登录",
  sms: "短信登录",
  password: "账号密码",
  cookie: "Cookie",
};

const paths = {
  qr: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h2v3h-2zM20 14h1v3M14 21h3m3-1h1v1",
  cookie: "M21 13A9 9 0 1 1 11 3q-1 7 5 6 0 5 5 4M8 9h.2m3 4h.2m-3 3h.2m7 1h.2",
  sms: "M4 4h16q2 0 2 2v10q0 2-2 2H9l-6 4v-4q-1 0-1-2V6q0-2 2-2ZM7 10h10m-10 4h6",
  password: "M6 10h12v11H6zM8 10V7a4 4 0 0 1 8 0v3",
  time: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2",
  refresh:
    "M20 9A8.5 8.5 0 0 0 5 7M20 4v5h-5M4 15a8.5 8.5 0 0 0 15 2M4 20v-5h5",
  broken:
    "M14 6l2-2a4 4 0 0 1 6 6l-4 4q-2 2-5 1M10 18l-2 2a4 4 0 0 1-6-6l4-4q2-2 5-1M3 3l18 18",
  login: "M14 4h5q2 0 2 2v12q0 2-2 2h-5M2 12h13m-5-5 5 5-5 5",
  error: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v6m0 3v.2",
  ok: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M8 12l3 3 5-6",
  github:
    "M9 22v-4c-4 1-4-2-6-3m12 7v-4q0-1-.6-1.8c4-.5 7-2 7-7 0-1.5-.5-2.7-1.6-3.8q.4-1.6-.2-3.4-1.5 0-4 1.6a14 14 0 0 0-7.2 0Q6 2 4.4 2q-.6 1.8-.2 3.4A5 5 0 0 0 2.6 9c0 5 3 6.7 7 7.2Q9 17 9 18",
};
function icon(key: keyof typeof paths) {
  const ns = "http://www.w3.org/2000/svg",
    svg = document.createElementNS(ns, "svg"),
    p = document.createElementNS(ns, "path");
  for (const [name, value] of Object.entries({
    viewBox: "0 0 24 24",
    "aria-hidden": "true",
    class: "glyph",
    stroke: "currentColor",
    fill: "none",
    "stroke-width": 1.85,
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
  }))
    svg.setAttribute(name, String(value));
  p.setAttribute("d", paths[key]);
  svg.append(p);
  return svg;
}

function group(cls: string, ...nodes: Node[]) {
  const div = el("div", "", cls);
  div.append(...nodes);
  return div;
}

function maskUid(uid: string | null): string {
  if (!uid) return "已脱敏";
  if (uid.length <= 4) return uid.slice(0, 1) + "•••";
  return uid.slice(0, 2) + "••••" + uid.slice(-2);
}

function formatTime(ms: number | null): string {
  if (!ms) return "尚未验活";
  const d = new Date(ms);
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  const hm =
    String(d.getHours()).padStart(2, "0") +
    ":" +
    String(d.getMinutes()).padStart(2, "0");
  const md =
    String(d.getMonth() + 1).padStart(2, "0") +
    "-" +
    String(d.getDate()).padStart(2, "0");
  return (sameDay ? "今天 " : md + " ") + hm;
}

export function appAccount(slug: string) {
  const entry = $<HTMLButtonElement>("#open-account");
  const box = $<HTMLDialogElement>("#manage");
  if (
    !entry ||
    !box ||
    typeof box.querySelector !== "function" ||
    typeof box.showModal !== "function"
  )
    return;

  const view = $<HTMLDivElement>("#account-view", box);
  const message = $<HTMLDivElement>("#message", box);
  const messageText = $<HTMLSpanElement>("span", message);
  const retryBtn = $<HTMLButtonElement>("#retry", message);
  const titleEl = $<HTMLHeadingElement>("#manage-title", box);
  const appNameEl = $<HTMLSpanElement>("#app-name", box);

  let csrf = "";
  let statusDto: StatusDto | null = null;
  let account: SafeAccount | null = null;
  let mode: Mode = "loading";
  let stage: Stage = "checking";
  let method: LoginMethod = "qr";
  let flowToken = 0;
  let sessionAbort: AbortController | null = null;
  let opAbort: AbortController | null = null;
  let pollTimer: ReturnType<typeof setTimeout> | undefined;
  let tickTimer: ReturnType<typeof setInterval> | undefined;
  let coolTimer: ReturnType<typeof setInterval> | undefined;
  let attemptId = "";
  let qrMatrix: boolean[][] | null = null;
  let qrEnd = 0;
  let qrPollMs = 2000;
  let retryAction: (() => void) | null = null;
  let qrState: QrFlowState = initialQrState();

  function dispatchQr(event: QrEvent): QrFlowState {
    qrState = reduceQr(qrState, event);
    return qrState;
  }

  function stopTimers() {
    clearTimeout(pollTimer);
    clearInterval(tickTimer);
    clearInterval(coolTimer);
    pollTimer = undefined;
    tickTimer = undefined;
    coolTimer = undefined;
  }

  function clearAlert() {
    message.hidden = true;
    messageText.textContent = "";
    retryAction = null;
  }

  function alertBar(text: string, action: (() => void) | null, label = "重试") {
    retryAction = action;
    retryBtn.hidden = !action;
    retryBtn.textContent = label;
    messageText.textContent = text;
    message.hidden = false;
    box.scrollTop = 0;
  }

  retryBtn.addEventListener("click", () => {
    const fn = retryAction;
    clearAlert();
    fn?.();
  });

  function scrubInputs() {
    for (const input of all("input, textarea", view)) {
      (input as HTMLInputElement).value = "";
    }
  }

  function abortOps() {
    opAbort?.abort();
    opAbort = null;
  }

  function reset(next: Mode, step: Stage = "checking") {
    const focusInside =
      view.contains(document.activeElement) ||
      message.contains(document.activeElement);
    flowToken++;
    stopTimers();
    abortOps();
    scrubInputs();
    clearAlert();
    mode = next;
    box.setAttribute(
      "aria-labelledby",
      mode === "guest" ? "guest-title" : "manage-title",
    );
    if (mode === "guest") box.removeAttribute("aria-describedby");
    else box.setAttribute("aria-describedby", "app-name");
    stage = step;
    view.replaceChildren();
    view.setAttribute(
      "aria-busy",
      String(
        mode === "loading" || (mode === "pending" && stage === "checking"),
      ),
    );
    box.scrollTop = 0;
    const active = document.activeElement as HTMLElement | null;
    if (
      box.open &&
      (focusInside ||
        !box.contains(document.activeElement) ||
        active?.closest("[hidden]"))
    ) {
      titleEl.focus({ preventScroll: true });
    }
  }

  function bestEffortCancelAttempt(id: string) {
    if (!id || !csrf) return;
    fetch(
      `/api/me/apps/${encodeURIComponent(slug)}/poll?attempt_id=${encodeURIComponent(id)}`,
      {
        method: "DELETE",
        headers: { "X-CSRF-Token": csrf },
        credentials: "same-origin",
        keepalive: true,
        signal: AbortSignal.timeout(4000),
      },
    ).catch(() => {});
  }

  function leave() {
    dispatchQr({ type: "close", epoch: qrState.epoch });
    const oldAttempt = attemptId;
    flowToken++;
    stopTimers();
    sessionAbort?.abort();
    sessionAbort = null;
    abortOps();
    attemptId = "";
    qrMatrix = null;
    qrEnd = 0;
    scrubInputs();
    clearAlert();
    view.replaceChildren();
    view.setAttribute("aria-busy", "false");
    if (oldAttempt) bestEffortCancelAttempt(oldAttempt);
    csrf = "";
    statusDto = null;
    account = null;
    method = "qr";
  }

  box.addEventListener("close", leave);
  box.addEventListener("cancel", () => {
    stopTimers();
    sessionAbort?.abort();
  });
  addEventListener("pagehide", () => {
    if (box.open) box.close();
  });

  function combinedSignal(extra?: AbortSignal): AbortSignal {
    const base = sessionAbort?.signal ?? new AbortController().signal;
    return extra
      ? AbortSignal.any([base, extra, AbortSignal.timeout(30000)])
      : AbortSignal.any([base, AbortSignal.timeout(30000)]);
  }

  function messageFor(code: string, status: number): string {
    if (code === "CREDENTIAL_INVALID") return "Cookie 无效，原连接已保留。";
    if (code === "RATE_LIMITED" || code === "BUSY" || status === 429)
      return "上游请求过多，请稍后重试。";
    if (code === "TIMEOUT" || code === "UPSTREAM_UNAVAILABLE" || status >= 500)
      return "网络超时，请检查连接后重试。";
    if (code === "LOGIN_METHOD_UNSUPPORTED") return "该登录方式暂未开放。";
    if (status === 404) return "二维码已失效，请重新获取。";
    return "操作失败，请稍后重试。";
  }

  async function request<T>(
    path: string,
    methodVerb = "GET",
    body?: unknown,
    extraSignal?: AbortSignal,
    retryCsrf = true,
  ): Promise<T> {
    const headers: Record<string, string> = {};
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (methodVerb !== "GET" && csrf) headers["X-CSRF-Token"] = csrf;
    const signal = combinedSignal(extraSignal);
    let res: Response;
    try {
      res = await fetch(path, {
        method: methodVerb,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        credentials: "same-origin",
        cache: "no-store",
        signal,
      });
    } catch (e) {
      if (signal.aborted) throw e;
      throw new HttpError(0, "TIMEOUT", "network");
    }
    if (res.status === 403 && methodVerb !== "GET" && retryCsrf) {
      const ok = await refreshCsrf(extraSignal);
      if (ok) return request<T>(path, methodVerb, body, extraSignal, false);
    }
    const data = (await res.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    if (!res.ok) {
      const err = (data?.error ?? {}) as { code?: string };
      const code = err.code || String(res.status);
      throw new HttpError(res.status, code, messageFor(code, res.status));
    }
    return data as T;
  }

  async function refreshCsrf(extraSignal?: AbortSignal): Promise<boolean> {
    const signal = combinedSignal(extraSignal);
    try {
      const res = await fetch("/api/me", {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
        signal,
      });
      if (res.status === 401) return false;
      if (!res.ok) throw new HttpError(res.status, "HTTP_" + res.status, "me");
      const data = (await res.json()) as { csrf?: string };
      csrf = data.csrf || "";
      return Boolean(csrf);
    } catch (e) {
      if (signal.aborted) throw e;
      throw new HttpError(0, "TIMEOUT", "network");
    }
  }

  function isAborted(e: unknown, token?: number): boolean {
    if (token !== undefined && token !== flowToken) return true;
    if (!box.open && e instanceof Error && e.name === "AbortError") return true;
    return Boolean(e instanceof Error && e.name === "AbortError");
  }

  function btn(
    label: string,
    fn: () => unknown,
    cls = "plain",
  ): HTMLButtonElement {
    const b = el("button", label, cls);
    b.type = "button";
    b.addEventListener("click", () => {
      if (b.disabled) return;
      try {
        const r = fn();
        if (r instanceof Promise) r.catch((e) => handleAsyncError(e));
      } catch (e) {
        handleAsyncError(e);
      }
    });
    return b;
  }

  function handleAsyncError(e: unknown) {
    if (e instanceof Error && e.name === "AbortError") return;
    const text = e instanceof HttpError ? e.message : messageFor("", 0);
    alertBar(text, null);
  }

  function bloom() {
    const tpl = $<HTMLTemplateElement>("#bloom");
    return tpl
      ? tpl.content.cloneNode(true)
      : document.createDocumentFragment();
  }

  function action(
    label: string,
    fn: () => unknown,
    symbol?: keyof typeof paths,
    variant = "",
  ) {
    const button = btn(label, fn, variant ? "action " + variant : "action");
    if (symbol) button.prepend(icon(symbol));
    return button;
  }

  function cat() {
    const img = el("img");
    img.src = box.dataset.catUrl || "/cat.svg";
    img.alt = "";
    return img;
  }

  function statusNote(text: string) {
    const p = el("p", text, "notice");
    p.setAttribute("role", "status");
    return p;
  }

  function waiting(text: string) {
    const pane = group("center loading loader", bloom(), el("span", text));
    pane.setAttribute("role", "status");
    view.append(pane);
  }

  function appLabel(): string {
    return statusDto?.app_name || String(appNameEl.textContent || "应用");
  }

  async function load() {
    reset("loading");
    waiting("正在读取账号…");
    const token = flowToken;
    try {
      const ok = await refreshCsrf();
      if (!box.open || token !== flowToken) return;
      if (!ok) {
        account = null;
        showGuest();
        return;
      }
      const st = await request<StatusDto>(
        `/api/me/apps/${encodeURIComponent(slug)}/status`,
      );
      if (!box.open || token !== flowToken) return;
      statusDto = st;
      appNameEl.textContent = st.app_name || appLabel();
      qrPollMs = st.qr_poll_interval_ms || 2000;
      account =
        st.account.connected || st.account.session_status === "expired"
          ? st.account
          : null;
      if (account) renderConnected();
      else disconnected();
    } catch (e) {
      if (isAborted(e, token) || !box.open) return;
      if (e instanceof HttpError && e.status === 401) {
        account = null;
        showGuest();
        return;
      }
      reset("disconnected");
      alertBar(
        e instanceof HttpError ? e.message : "网络超时，请检查连接后重试。",
        () => void load(),
      );
    }
  }

  function showGuest() {
    reset("guest");
    account = null;
    const headline = el("h2", "登录 MCP Hub");
    headline.id = "guest-title";
    headline.tabIndex = -1;
    const link = el("a", "使用 GitHub 登录", "primary action");
    link.href = "/auth/github";
    link.prepend(icon("github"));
    view.append(
      group("center welcome", group("mascot poster1", cat()), headline, link),
    );
    headline.focus({ preventScroll: true });
  }

  function disconnected(selected?: LoginMethod, notice = "") {
    reset("disconnected");
    const methods = statusDto?.methods ?? [];
    if (!methods.length) {
      view.append(statusNote(notice || "当前没有可用的登录方式"));
      if (account) view.append(btn("返回账号", renderConnected, "plain back"));
      return;
    }
    const nextMethod =
      selected && methods.includes(selected)
        ? selected
        : methods.includes(method)
          ? method
          : methods[0]!;
    method = nextMethod;
    if (notice) view.append(statusNote(notice));
    const panel = loginTabs(methods);
    if (method === "qr") {
      panel.className = "scan-intro";
      panel.append(
        $<HTMLTemplateElement>("#scan-art", box).content.cloneNode(true),
        action("获取二维码", startQr, "qr"),
      );
    } else renderFields(panel);
    if (account) view.append(btn("返回账号", renderConnected, "plain back"));
  }

  function loginTabs(methods: LoginMethod[]) {
    const tabs = el("div", "", "methods");
    const panel = el("div");
    tabs.setAttribute("role", "tablist");
    tabs.setAttribute("aria-label", "登录方式");
    panel.setAttribute("role", "tabpanel");
    panel.id = "method-panel";
    panel.setAttribute("aria-labelledby", "tab-" + method);

    const paintTabs = () => {
      for (const child of Array.from(tabs.children) as HTMLButtonElement[]) {
        const selectedTab = child.id === "tab-" + method;
        child.setAttribute("aria-selected", String(selectedTab));
        child.tabIndex = selectedTab ? 0 : -1;
      }
      panel.setAttribute("aria-labelledby", "tab-" + method);
    };

    for (const key of methods) {
      const b = el("button", LABELS[key]);
      b.type = "button";
      b.setAttribute("role", "tab");
      b.id = "tab-" + key;
      b.setAttribute("aria-controls", panel.id);
      b.addEventListener("click", () => {
        if (method !== key) {
          cancelFlow(key);
        }
        $(`#tab-${key}`, box)?.focus({ preventScroll: true });
      });
      tabs.append(b);
    }
    paintTabs();
    tabs.addEventListener("keydown", (e) => {
      const choices = methods;
      const i = choices.indexOf(method);
      const n = choices.length;
      const pos = {
        ArrowRight: (i + 1) % n,
        ArrowLeft: (i + n - 1) % n,
        Home: 0,
        End: n - 1,
      }[e.key];
      if (pos === undefined) return;
      e.preventDefault();
      const target = choices[pos]!;
      if (target !== method) cancelFlow(target);
      $(`#tab-${target}`, box)?.focus({ preventScroll: true });
    });
    view.append(tabs, panel);
    return panel;
  }

  function renderFields(panel: HTMLElement) {
    panel.className = "fields";
    const inputs: HTMLInputElement[] = [];
    let challengeId = "";
    const submit = action("登录并连接", verifyMethod);
    const cookie = el("textarea");
    let sentPhone = "";
    function field(label: string, type: string, pattern?: string) {
      const input = el("input");
      input.type = type;
      input.placeholder = label;
      input.setAttribute("aria-label", label);
      input.autocomplete = type === "password" ? "current-password" : "off";
      input.required = true;
      if (pattern) {
        input.pattern = pattern;
        input.inputMode = "numeric";
      }
      inputs.push(input);
      return input;
    }
    function update() {
      submit.disabled =
        method === "cookie"
          ? !cookie.value.trim()
          : inputs.some(
              (input) =>
                input.disabled || !input.validity.valid || !input.value.trim(),
            );
    }
    if (method === "cookie") {
      cookie.rows = 4;
      cookie.maxLength = statusDto!.limits.cookie_max_chars;
      cookie.placeholder = "粘贴 Cookie";
      cookie.setAttribute("aria-label", "Cookie");
      cookie.autocomplete = "off";
      cookie.spellcheck = false;
      panel.append(cookie);
    } else if (method === "sms") {
      const phone = field("手机号", "tel", "1[0-9]{10}");
      phone.maxLength = 11;
      const code = field("短信验证码", "text", "[0-9]{6}");
      code.maxLength = 6;
      const note = el("small");
      note.setAttribute("role", "status");
      let until = 0;
      const send = action(
        "发送验证码",
        async () => {
          clearAlert();
          const token = flowToken;
          const ctrl = (opAbort = new AbortController());
          send.disabled = phone.disabled = true;
          update();
          try {
            const data = await request<SmsStartDto>(
              `/api/me/apps/${encodeURIComponent(slug)}/start`,
              "POST",
              { method: "sms", phone: phone.value, area_code: "+86" },
              ctrl.signal,
            );
            if (token !== flowToken || !box.open) return;
            challengeId = data.challenge_id;
            sentPhone = phone.value;
            code.value = "";
            until = Date.now() + data.resend_after_sec * 1000;
            note.textContent =
              "验证码已发送至尾号 " + sentPhone.slice(-4) + " 的手机";
            coolTimer = setInterval(updateSms, 500);
          } finally {
            if (token === flowToken && box.open) {
              phone.disabled = false;
              updateSms();
              code.focus();
            }
          }
        },
        undefined,
        "quiet",
      );
      function updateSms() {
        const seconds = Math.ceil((until - Date.now()) / 1000);
        if (seconds <= 0) clearInterval(coolTimer);
        send.disabled = seconds > 0 || !phone.validity.valid;
        send.textContent =
          seconds > 0
            ? seconds + " 秒后重发"
            : sentPhone
              ? "重新发送"
              : "发送验证码";
        note.hidden = code.disabled = !sentPhone || phone.value !== sentPhone;
        update();
      }
      phone.addEventListener("input", updateSms);
      updateSms();
      panel.append(group("sms-row", phone, send), code, note);
    } else {
      const user = field("账号", "text"),
        pass = field("密码", "password");
      pass.maxLength = statusDto!.limits.password_max_chars;
      panel.append(user, pass);
    }
    panel.addEventListener("input", update);
    panel.addEventListener("keydown", (e) => {
      if (
        method !== "cookie" &&
        e.key === "Enter" &&
        !e.isComposing &&
        e.target instanceof HTMLInputElement
      ) {
        e.preventDefault();
        submit.click();
      }
    });
    panel.append(submit);
    update();

    async function verifyMethod() {
      clearAlert();
      const capturedMethod = method;
      const inputVals = inputs.map((i) => i.value);
      const userVal = inputVals[0] ?? "";
      const passVal = inputVals[1] ?? "";
      const codeVal = inputVals[1] ?? "";
      const cookieVal = cookie.value;

      reset("pending", "checking");
      const ctrl = new AbortController();
      opAbort = ctrl;
      const token = flowToken;
      waiting("正在验证账号…");
      view.append(btn("取消并返回", () => cancelFlow(), "plain back"));

      let body: Record<string, unknown>;
      if (capturedMethod === "cookie") {
        body = { method: "cookie", cookie: cookieVal };
      } else if (capturedMethod === "password") {
        body = {
          method: "password",
          username: userVal,
          password: passVal,
          ...(challengeId ? { challenge_id: challengeId } : {}),
        };
      } else {
        body = {
          method: "sms",
          challenge_id: challengeId,
          phone: userVal,
          code: codeVal,
        };
      }
      try {
        const data = await request<ChallengeResult>(
          `/api/me/apps/${encodeURIComponent(slug)}/submit`,
          "POST",
          body,
          ctrl.signal,
        );
        if (!box.open || token !== flowToken) return;
        opAbort = null;
        if (data.status === "challenge_required") {
          disconnected(
            capturedMethod,
            "此登录方式需要额外验证，请选择其他方式",
          );
          return;
        }
        account = data.account;
        renderConnected();
      } catch (e) {
        if (!box.open || token !== flowToken || ctrl.signal.aborted) return;
        opAbort = null;
        const err =
          e instanceof HttpError ? e : new HttpError(0, "TIMEOUT", "timeout");
        disconnected(capturedMethod);
        alertBar(
          err.message,
          err.code === "CREDENTIAL_INVALID"
            ? () => {
                disconnected(capturedMethod);
                $("textarea, input", view)?.focus();
              }
            : () => disconnected(capturedMethod),
          err.code === "CREDENTIAL_INVALID" ? "重新填写" : "重试",
        );
      }
    }
  }

  function cancelFlow(selected = method) {
    dispatchQr({ type: "cancel", epoch: qrState.epoch });
    flowToken++;
    stopTimers();
    opAbort?.abort();
    opAbort = null;
    const id = attemptId;
    attemptId = "";
    qrMatrix = null;
    qrEnd = 0;
    scrubInputs();
    if (id) bestEffortCancelAttempt(id);
    disconnected(selected);
  }

  async function startQr() {
    if (!csrf) {
      showGuest();
      return;
    }
    reset("pending", "checking");
    method = "qr";
    dispatchQr({ type: "start", epoch: flowToken });
    waiting("正在获取二维码…");
    view.append(btn("取消并返回", () => cancelFlow(), "plain back"));
    const token = flowToken;
    const ctrl = new AbortController();
    opAbort = ctrl;
    try {
      const data = await request<QrStartDto>(
        `/api/me/apps/${encodeURIComponent(slug)}/start`,
        "POST",
        { method: "qr" },
        ctrl.signal,
      );
      if (!box.open || token !== flowToken) return;
      const started = dispatchQr({
        type: "started",
        epoch: token,
        attemptId: data.attempt_id,
        expiresAt: data.expires_at,
        pollMs: qrPollMs,
        matrix: data.matrix,
      });
      if (started.kind !== "waiting") return;
      attemptId = started.attemptId;
      qrMatrix = started.matrix;
      qrEnd = started.expiresAt;
      drawQrPane("waiting");
      schedulePoll(qrPollMs, token);
    } catch (e) {
      if (!box.open || token !== flowToken || ctrl.signal.aborted) return;
      opAbort = null;
      const err = e instanceof HttpError ? e : new HttpError(0, "TIMEOUT", "t");
      dispatchQr({ type: "cancel", epoch: token });
      disconnected("qr");
      alertBar(err.message, () => void startQr());
    }
  }

  function drawQrPane(step: Exclude<Stage, "checking">) {
    stage = step;
    clearInterval(tickTimer);
    clearAlert();
    view.replaceChildren();
    view.setAttribute("aria-busy", "false");
    const pane = loginTabs(statusDto!.methods);
    pane.className = "center scan";
    const paper = group("qr");
    pane.append(paper);
    view.append(btn("取消扫码", () => cancelFlow(), "plain back"));
    if (step === "expired" || step === "failed") {
      const failed = step === "failed";
      paper.classList.add("stale");
      paper.setAttribute("role", failed ? "alert" : "status");
      paper.append(cat(), el("strong", failed ? "扫码失败" : "二维码已过期"));
      pane.append(
        action(failed ? "重新获取二维码" : "刷新二维码", startQr, "refresh"),
      );
      return;
    }
    if (step === "scanned") {
      qrMatrix = null;
      paper.classList.add("scanned");
      paper.setAttribute("role", "status");
      paper.append(cat(), el("strong", "已扫码，请在手机确认"));
    } else if (qrMatrix) paper.append(renderQrSvg(qrMatrix));
    const time = el("time");
    pane.append(
      group(
        "countdown",
        el(
          "strong",
          step === "scanned" ? "等待确认" : "用" + appLabel() + "扫码",
        ),
        time,
      ),
    );
    function tick() {
      const left = Math.ceil((qrEnd - Date.now()) / 1000);
      if (left <= 0) return expireQr();
      time.textContent = [Math.floor(left / 60), left % 60]
        .map((n) => String(n).padStart(2, "0"))
        .join(":");
    }
    tickTimer = setInterval(tick, 500);
    tick();
  }

  function expireQr(step: "expired" | "failed" = "expired") {
    const old = attemptId;
    const event = step === "failed" ? "poll_failed" : "poll_expired";
    if (old)
      dispatchQr({
        type: event,
        epoch: qrState.epoch,
        attemptId: old,
        ...(step === "failed" ? { message: "扫码失败" } : {}),
      });
    flowToken++;
    stopTimers();
    abortOps();
    attemptId = "";
    qrMatrix = null;
    if (old) bestEffortCancelAttempt(old);
    drawQrPane(step);
  }

  function schedulePoll(ms: number, token: number) {
    clearTimeout(pollTimer);
    pollTimer = setTimeout(() => void pollOnce(token), ms);
  }

  async function pollOnce(token: number) {
    if (!box.open || token !== flowToken || !attemptId) return;
    const currentAttempt = attemptId;
    try {
      const data = await request<QrPollDto>(
        `/api/me/apps/${encodeURIComponent(slug)}/poll`,
        "POST",
        { attempt_id: currentAttempt },
        opAbort?.signal,
      );
      if (!box.open || token !== flowToken || attemptId !== currentAttempt)
        return;
      if (message.hidden === false) clearAlert();
      if (data.status === "confirmed" && data.account) {
        dispatchQr({
          type: "poll_connected",
          epoch: token,
          attemptId: currentAttempt,
        });
        account = data.account;
        attemptId = "";
        qrMatrix = null;
        stopTimers();
        renderConnected();
        return;
      }
      if (data.status === "expired") {
        expireQr();
        return;
      }
      if (data.status === "failed") {
        expireQr("failed");
        if (data.error_code === "SUPERSEDED_BY_NEWER_LOGIN") void load();
        return;
      }
      if (data.status === "scanned") {
        const next = dispatchQr({
          type: "poll_scanned",
          epoch: token,
          attemptId: currentAttempt,
          ...(data.expires_at > Date.now()
            ? { expiresAt: data.expires_at }
            : {}),
        });
        if (next.kind === "scanned") {
          qrEnd = next.expiresAt;
          if (stage !== "scanned") drawQrPane("scanned");
        }
      } else {
        dispatchQr({
          type: "poll_waiting",
          epoch: token,
          attemptId: currentAttempt,
          ...(data.expires_at > Date.now()
            ? { expiresAt: data.expires_at }
            : {}),
        });
        if (data.expires_at > Date.now()) qrEnd = data.expires_at;
      }
      schedulePoll(qrPollMs, token);
    } catch (e) {
      if (
        !box.open ||
        token !== flowToken ||
        (e instanceof Error && e.name === "AbortError")
      )
        return;
      const err = e instanceof HttpError ? e : new HttpError(0, "TIMEOUT", "t");
      alertBar(err.message, () => schedulePoll(0, token));
      schedulePoll(5000, token);
    }
  }

  function renderConnected() {
    if (!account) return disconnected();
    reset("connected");
    const signal = el("span", "", "signal");
    signal.setAttribute("role", "status");
    signal.setAttribute("aria-atomic", "true");
    const who = group(
      "who",
      el("h3", account.display_name || "已连接账号"),
      el("code", "UID " + maskUid(account.account_id)),
    );
    const ticket = group(
      "ticket",
      group("ticket-head", bloom(), who, signal),
      group("seam"),
    );
    const meta = el("dl", "", "ticket-meta");
    function field(symbol: keyof typeof paths, label: string, value: string) {
      const term = el("dt", label),
        item = el("dd", value);
      term.prepend(icon(symbol));
      meta.append(group("", term, item));
      return item;
    }
    const via = account.auth_method ?? "qr";
    field(via, "登录方式", LABELS[via]);
    const time = field(
      "time",
      "上次验活",
      formatTime(account.last_verified_at),
    );
    ticket.append(meta);
    const unlink = action("解绑账号", confirmUnlink, "broken", "quiet");
    const check = action("立即验活", () =>
      account?.session_status === "expired" ? disconnected() : verify(),
    );
    const actions = group("actions", unlink, check);
    view.append(ticket, actions);

    function result(state: "ready" | "checking" | "ok" | "expired" | "error") {
      const labels = {
        ready: "已连接",
        checking: "验活中",
        ok: "验活正常",
        expired: "已失效",
        error: "验活超时",
      };
      signal.dataset.state = state;
      signal.textContent = labels[state];
      if (state !== "ready") {
        const glyph = icon(
          state === "checking" ? "refresh" : state === "ok" ? "ok" : "error",
        );
        if (state === "checking") glyph.classList.add("turning");
        signal.prepend(glyph);
      }
      check.disabled = unlink.disabled = state === "checking";
      check.setAttribute("aria-busy", String(check.disabled));
      check.textContent =
        state === "expired"
          ? "重新登录"
          : state === "error"
            ? "重试验活"
            : "立即验活";
      check.prepend(icon(state === "expired" ? "login" : "refresh"));
      time.classList.toggle("changed", state === "ok");
    }
    result(account.session_status === "expired" ? "expired" : "ready");

    async function verify() {
      const token = flowToken;
      result("checking");
      try {
        const data = await request<{ account: SafeAccount }>(
          `/api/me/apps/${encodeURIComponent(slug)}/verify`,
          "POST",
          {},
        );
        if (!box.open || token !== flowToken) return;
        account = data.account;
        if (account.session_status === "unbound") {
          account = null;
          return disconnected();
        }
        time.textContent = formatTime(account.last_verified_at);
        result(
          account.connected
            ? "ok"
            : account.session_status === "expired"
              ? "expired"
              : "error",
        );
      } catch (e) {
        if (!box.open || token !== flowToken) return;
        if (e instanceof HttpError && e.status === 401) return showGuest();
        result("error");
      }
    }

    function confirmUnlink() {
      const detail = el("p", "仅断开 MCP Hub 的连接。");
      const question = group("question", el("h3", "解绑这个账号？"), detail);
      const toggle = el("input");
      toggle.type = "checkbox";
      const cancel = action(
        "取消",
        () => {
          clearAlert();
          question.replaceWith(meta);
          actions.replaceChildren(unlink, check);
          unlink.focus({ preventScroll: true });
        },
        undefined,
        "quiet",
      );
      const accept = action(
        "确认解绑",
        async () => {
          clearAlert();
          accept.disabled = cancel.disabled = toggle.disabled = true;
          accept.textContent = "正在解绑…";
          const token = flowToken;
          try {
            const result = await request<DisconnectDto>(
              `/api/me/apps/${encodeURIComponent(slug)}?upstream_logout=${toggle.checked}`,
              "DELETE",
            );
            if (!box.open || token !== flowToken) return;
            account = null;
            disconnected(
              "qr",
              result.upstream_logout === "unconfirmed"
                ? "已解绑，上游注销结果未确认。"
                : result.upstream_logout === "confirmed"
                  ? "已解绑并注销上游登录"
                  : "账号已解绑",
            );
          } catch (e) {
            if (!box.open || token !== flowToken) return;
            if (e instanceof HttpError && e.status === 401) return showGuest();
            confirmUnlinkAfterFailure();
          }
        },
        undefined,
        "destroy",
      );
      function confirmUnlinkAfterFailure() {
        cancel.disabled = false;
        toggle.disabled = accept.disabled = false;
        toggle.checked = false;
        describe();
        alertBar("未能解绑，请重新确认", () => cancel.click(), "返回");
      }
      function describe() {
        detail.textContent = toggle.checked
          ? "其他设备可能需要重新登录。"
          : "仅断开 MCP Hub 的连接。";
        accept.textContent = toggle.checked ? "确认注销并解绑" : "确认解绑";
      }
      if (statusDto?.upstream_logout) {
        const label = el("label", "同时注销上游登录");
        label.prepend(toggle);
        question.append(label);
        toggle.addEventListener("change", describe);
      }
      meta.replaceWith(question);
      actions.replaceChildren(cancel, accept);
      cancel.focus({ preventScroll: true });
    }
  }

  entry.addEventListener("click", () => {
    if (box.open) return;
    sessionAbort?.abort();
    sessionAbort = new AbortController();
    showDialog(box, entry);
    void load().catch(handleAsyncError);
  });
}
