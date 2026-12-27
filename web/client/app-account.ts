import { $, all, el, showDialog } from "./ui.js";
import { renderQrSvg } from "./app-qr";

type LoginMethod = "qr" | "password" | "sms" | "cookie";
type Mode = "loading" | "guest" | "disconnected" | "pending" | "connected";
type Stage = "waiting" | "scanned" | "expired" | "checking";

type SafeAccount = {
  connected: boolean;
  auth_method?: LoginMethod | null;
  session_status: "unbound" | "active" | "expired" | "unknown";
  display_name: string | null;
  account_id: string | null;
  connected_at: number | null;
  last_verified_at: number | null;
  last_error_code: string | null;
};

type StatusDto = {
  slug: string;
  app_name: string;
  methods: LoginMethod[];
  account: SafeAccount;
  qr_poll_interval_ms: number;
  qr_ttl_ms: number;
  limits: { cookie_max_chars: number; password_max_chars: number };
};

type QrStartDto = {
  attempt_id: string;
  method: "qr";
  status: "new";
  size: number;
  matrix: boolean[][];
  expires_at: number;
};

type QrPollDto = {
  attempt_id: string;
  status: "new" | "scanned" | "confirmed" | "expired" | "failed";
  expires_at: number;
  account: SafeAccount | null;
  error_code: string | null;
};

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
  sms: "短信验证码",
  password: "账号密码",
  cookie: "Cookie 兜底",
};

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
  const hint = $("#hint");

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
    stage = step;
    view.replaceChildren();
    view.setAttribute(
      "aria-busy",
      String(mode === "loading" || stage === "checking"),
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
        body: body !== undefined ? JSON.stringify(body) : undefined,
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
      any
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

  function mascot(): HTMLDivElement {
    const wrap = el("div", "", "mascot");
    const img = el("img");
    img.src = box.dataset.catUrl || "/cat.svg";
    img.alt = "";
    wrap.append(img);
    return wrap;
  }

  function statusNote(text: string) {
    const p = el("p", text, "notice");
    p.setAttribute("role", "status");
    return p;
  }

  function waiting(text: string) {
    const pane = el("div", "", "center wait");
    pane.setAttribute("role", "status");
    const loader = el("div", "", "loader");
    loader.append(bloom(), text);
    pane.append(loader);
    view.append(pane);
  }

  function updateHint() {
    if (!hint) return;
    const on = Boolean(account?.connected);
    hint.classList.toggle("linked", on);
    hint.textContent = on
      ? "已连接番茄账号" +
        (account?.display_name ? " · " + account.display_name : "")
      : "连接番茄账号，供此服务使用。";
  }

  function appLabel(): string {
    return statusDto?.app_name || String(appNameEl.textContent || "番茄小说");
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
      if (st.account.connected) {
        account = st.account;
        renderConnected();
      } else {
        account = null;
        disconnected(
          undefined,
          st.account.session_status === "expired"
            ? "登录状态已失效，请重新连接。"
            : "",
        );
      }
      updateHint();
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
    updateHint();
    const content = el("div", "", "center intro");
    const link = el("a", "使用 GitHub 登录", "primary");
    link.href = "/auth/github";
    content.append(
      mascot(),
      el("h3", "请先登录 MCP Hub"),
      el("p", "使用维护者的 GitHub 账号登录后，即可管理应用账号。"),
      link,
    );
    view.append(content);
  }

  function home() {
    if (!csrf) {
      showGuest();
      return;
    }
    if (account?.connected) renderConnected();
    else disconnected();
  }

  function disconnected(selected?: LoginMethod, notice = "") {
    reset("disconnected");
    const methods = statusDto?.methods?.length
      ? statusDto.methods
      : (["qr", "cookie"] as LoginMethod[]);
    const nextMethod =
      selected && methods.includes(selected)
        ? selected
        : methods.includes(method)
          ? method
          : methods[0]!;
    method = nextMethod;
    if (notice) view.append(statusNote(notice));
    const tabs = el("div", "", "clients methods");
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
      const label =
        key === "cookie" && methods.length === 4 ? "Cookie" : LABELS[key];
      const b = el("button", label);
      b.type = "button";
      b.setAttribute("role", "tab");
      b.id = "tab-" + key;
      b.setAttribute("aria-controls", panel.id);
      b.addEventListener("click", () => {
        if (method !== key) {
          disconnected(key);
          clearAlert();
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
      disconnected(target);
      clearAlert();
      $(`#tab-${target}`, box)?.focus({ preventScroll: true });
    });
    view.append(tabs, panel);
    if (method === "qr") {
      panel.className = "center intro";
      panel.append(
        mascot(),
        el("p", "用" + appLabel() + " App 扫码，在手机上确认登录。"),
        btn("获取二维码", () => startQr(), "primary"),
      );
    } else {
      renderFields(panel, methods);
    }
    if (account?.connected) {
      view.append(btn("返回原连接", () => renderConnected(), "plain back"));
    }
  }

  function renderFields(panel: HTMLElement, _choices: LoginMethod[]) {
    panel.className = "fields";
    const inputs: HTMLInputElement[] = [];
    let challengeId = "";
    let lastSent = 0;
    let cooldown: (() => void) | null = null;

    function field(
      title: string,
      placeholder: string,
      type: string,
      pattern?: string,
      isArea = false,
    ): HTMLLabelElement {
      const label = el("label", title);
      const input = isArea ? el("textarea") : el("input");
      if (!isArea) {
        const inp = input as HTMLInputElement;
        inp.type = type;
        if (pattern) inp.pattern = pattern;
        if (type === "tel") {
          inp.inputMode = "numeric";
          inp.maxLength = 24;
        }
        inputs.push(inp);
      } else {
        const ta = input as HTMLTextAreaElement;
        ta.rows = 3;
        ta.maxLength = 16384;
      }
      input.autocomplete = "off";
      input.spellcheck = false;
      input.required = true;
      input.placeholder = placeholder;
      input.addEventListener("input", update);
      input.addEventListener("keydown", (ev: Event) => {
        const e = ev as KeyboardEvent;
        if (!isArea && e.key === "Enter" && !e.isComposing && valid()) {
          e.preventDefault();
          submit.click();
        }
      });
      label.append(input);
      return label;
    }

    const submit = btn("验证并连接", () => verifyMethod(), "primary");
    function allControls(): (HTMLInputElement | HTMLTextAreaElement)[] {
      return [...panel.querySelectorAll<HTMLInputElement>("input, textarea")];
    }
    function valid(): boolean {
      const list = allControls();
      return (
        list.length > 0 &&
        list.every((c) => c.validity.valid && c.value.trim().length > 0)
      );
    }
    function update() {
      submit.disabled = !valid();
    }

    if (method === "cookie") {
      const label = field(
        "Cookie",
        "粘贴番茄网页登录后的完整 Cookie",
        "textarea",
        undefined,
        true,
      );
      const tip = el(
        "small",
        account
          ? "验证成功后才会替换现有连接。"
          : "Cookie 仅用于上游验活，Hub 只保存加密密文。",
      );
      panel.append(label, tip);
    } else if (method === "sms") {
      const phoneLabel = field("手机号", "11 位手机号", "tel", "1[0-9]{10}");
      const codeLabel = field("短信验证码", "6 位数字", "text", "[0-9]{4,8}");
      const tip = el("small", "验证码将发送至上方手机号。");
      tip.setAttribute("role", "status");
      const send = btn(
        "发送验证码",
        async () => {
          clearAlert();
          const phone = (
            phoneLabel.querySelector("input") as HTMLInputElement
          ).value.trim();
          try {
            const res = await request<{
              challenge_id: string;
              resend_after_sec: number;
            }>(`/api/me/apps/${encodeURIComponent(slug)}/start`, "POST", {
              method: "sms",
              phone,
              area_code: "+86",
            });
            challengeId = res.challenge_id;
            lastSent = Date.now();
            codeLabel.querySelector("input")?.focus();
            cooldown?.();
            clearInterval(coolTimer);
            cooldown = () => {
              const remain = Math.max(
                0,
                Math.ceil((lastSent + 60000 - Date.now()) / 1000),
              );
              send.disabled = remain > 0;
              send.textContent = remain ? remain + " 秒后重发" : "发送验证码";
              tip.textContent = remain
                ? "验证码已发送，请查收短信。"
                : "验证码将发送至上方手机号。";
              if (!remain) {
                clearInterval(coolTimer);
                coolTimer = undefined;
              }
            };
            cooldown();
            coolTimer = setInterval(cooldown, 500);
          } catch (e) {
            if (e instanceof Error && e.name === "AbortError") return;
            const err =
              e instanceof HttpError ? e : new HttpError(0, "TIMEOUT", "t");
            alertBar(err.message, null);
          }
        },
        "login",
      );
      const codeRow = el("div", "", "row");
      codeRow.append(codeLabel, send);
      panel.append(phoneLabel, codeRow, tip);
    } else {
      panel.append(
        field("账号", "输入登录账号", "text"),
        field("密码", "输入登录密码", "password"),
        el("small", "密码仅用于本次登录验证，不会保存在 Hub。"),
      );
      const pass = panel.querySelector(
        'input[type="password"]',
      ) as HTMLInputElement | null;
      if (pass) pass.autocomplete = "current-password";
    }
    panel.append(submit);
    update();

    async function verifyMethod() {
      clearAlert();
      const capturedMethod = method;
      const inputVals = inputs.map((i) => i.value);
      const userVal = inputVals[0] ?? "";
      const passVal = inputVals[1] ?? "";
      const codeVal = inputVals[1] ?? "";
      const cookieVal =
        (panel.querySelector("textarea") as HTMLTextAreaElement | null)
          ?.value ?? "";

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
        const data = await request<{ account: SafeAccount }>(
          `/api/me/apps/${encodeURIComponent(slug)}/submit`,
          "POST",
          body,
          ctrl.signal,
        );
        if (!box.open || token !== flowToken) return;
        opAbort = null;
        account = data.account;
        renderConnected("连接成功");
        updateHint();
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

  function cancelFlow() {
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
    home();
  }

  async function startQr() {
    if (!csrf) {
      showGuest();
      return;
    }
    reset("pending", "checking");
    method = "qr";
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
      opAbort = null;
      attemptId = data.attempt_id;
      qrMatrix = data.matrix;
      qrEnd = data.expires_at;
      drawQrPane("waiting");
      schedulePoll(qrPollMs, token);
    } catch (e) {
      if (!box.open || token !== flowToken || ctrl.signal.aborted) return;
      opAbort = null;
      const err = e instanceof HttpError ? e : new HttpError(0, "TIMEOUT", "t");
      disconnected("qr");
      alertBar(err.message, () => void startQr());
    }
  }

  function drawQrPane(step: "waiting" | "scanned" | "expired") {
    stage = step;
    clearInterval(tickTimer);
    tickTimer = undefined;
    view.replaceChildren();
    view.setAttribute("aria-busy", "false");
    const pane = el("div", "", "center scan");
    const paper = el("div", "", "qr-paper");
    const title = el("h3");
    title.setAttribute("role", "status");
    pane.append(paper, title);

    if (step === "expired") {
      paper.classList.add("stale");
      const ns = "http://www.w3.org/2000/svg";
      const icon = document.createElementNS(ns, "svg");
      icon.setAttribute("width", "58");
      icon.setAttribute("height", "58");
      icon.setAttribute("viewBox", "0 0 24 24");
      icon.setAttribute("aria-hidden", "true");
      const hand = document.createElementNS(ns, "path");
      hand.setAttribute(
        "d",
        "M22 12a10 10 0 1 1-20 0a10 10 0 1 1 20 0M12 6v6l4 2",
      );
      hand.setAttribute("fill", "none");
      hand.setAttribute("stroke", "currentColor");
      hand.setAttribute("stroke-linecap", "round");
      icon.append(hand);
      paper.append(icon);
      title.textContent = "二维码已过期";
      pane.append(btn("刷新二维码", () => startQr(), "primary"));
    } else if (step === "scanned") {
      paper.classList.add("done");
      paper.append(bloom());
      title.textContent = "已扫码，请在手机上确认";
    } else {
      if (qrMatrix) paper.append(renderQrSvg(qrMatrix));
      title.textContent = "请用" + appLabel() + " App 扫码";
    }

    if (step !== "expired") {
      const countdown = el("small");
      pane.append(countdown);
      const tick = () => {
        const remaining = Math.max(0, Math.ceil((qrEnd - Date.now()) / 1000));
        if (remaining <= 0) {
          expireQr();
          return;
        }
        countdown.textContent =
          (step === "waiting" ? "等待扫码" : "等待确认") +
          " · " +
          remaining +
          " 秒后过期";
      };
      tickTimer = setInterval(tick, 200);
      tick();
    }
    pane.append(btn("取消并返回", () => cancelFlow(), "plain back"));
    view.append(pane);
  }

  function expireQr() {
    if (!attemptId && mode !== "pending") return;
    const old = attemptId;
    flowToken++;
    stopTimers();
    attemptId = "";
    qrMatrix = null;
    if (old) bestEffortCancelAttempt(old);
    drawQrPane("expired");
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
      );
      if (!box.open || token !== flowToken || attemptId !== currentAttempt)
        return;
      if (message.hidden === false) clearAlert();
      if (data.status === "confirmed" && data.account) {
        account = data.account;
        attemptId = "";
        qrMatrix = null;
        stopTimers();
        renderConnected("连接成功");
        updateHint();
        return;
      }
      if (data.status === "expired") {
        expireQr();
        return;
      }
      if (data.status === "failed") {
        const old = attemptId;
        attemptId = "";
        qrMatrix = null;
        flowToken++;
        stopTimers();
        if (old) bestEffortCancelAttempt(old);
        disconnected("qr");
        alertBar(
          data.error_code === "SUPERSEDED_BY_NEWER_LOGIN"
            ? "账号已在其他窗口完成连接。"
            : "扫码登录未完成验证，请刷新二维码重试。",
          () => void startQr(),
        );
        return;
      }
      if (data.status === "scanned" && stage !== "scanned")
        drawQrPane("scanned");
      if (data.expires_at > Date.now()) qrEnd = data.expires_at;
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

  function renderConnected(note = "") {
    reset("connected");
    if (!account) {
      disconnected();
      return;
    }
    if (note) view.append(statusNote(note));
    const profile = el("div", "", "profile");
    const avatar = el("div", "", "avatar");
    avatar.append(bloom());
    const who = el("div");
    who.append(
      el("strong", account.display_name || "已连接账号"),
      el("code", "UID " + maskUid(account.account_id)),
    );
    const live = el("span", "", "live");
    live.append(el("i"), "已连接");
    const info = el("dl");
    const via = el("dd");
    const methodLabel =
      account.auth_method && LABELS[account.auth_method]
        ? LABELS[account.auth_method]
        : "扫码登录";
    via.append(el("span", methodLabel, "tag"));
    info.append(
      el("dt", "登录方式"),
      via,
      el("dt", "上次验活"),
      el("dd", formatTime(account.last_verified_at)),
    );
    const head = el("div", "", "row");
    head.append(avatar, who, live);
    profile.append(head, info);

    const actions = el("div", "", "row manage-actions");
    const check = btn(
      "立即验活",
      async () => {
        clearAlert();
        danger.open = false;
        danger.inert = true;
        unlink.disabled = true;
        check.disabled = true;
        check.setAttribute("aria-busy", "true");
        check.textContent = "验活中…";
        const token = flowToken;
        try {
          const data = await request<{ account: SafeAccount }>(
            `/api/me/apps/${encodeURIComponent(slug)}/verify`,
            "POST",
            {},
          );
          if (!box.open || token !== flowToken) return;
          account = data.account;
          if (account.connected) renderConnected("验活成功，连接正常");
          else {
            disconnected(undefined, "登录已失效，请重新连接。");
            updateHint();
          }
        } catch (e) {
          if (!box.open || token !== flowToken) return;
          danger.inert = false;
          unlink.disabled = false;
          check.disabled = false;
          check.removeAttribute("aria-busy");
          check.textContent = "立即验活";
          const err =
            e instanceof HttpError ? e : new HttpError(0, "TIMEOUT", "t");
          alertBar(err.message, () => void check.click(), "重试");
        }
      },
      "primary",
    );
    const unlink = btn("解绑账号", () => {
      clearAlert();
      danger.open = false;
      actions.hidden = true;
      local.hidden = false;
      $(".plain", local)?.focus({ preventScroll: true });
    });

    function confirm(upstream: boolean) {
      const block = el("div", "", "confirm-box");
      const back = btn(
        "取消",
        () => {
          if (upstream) {
            danger.open = false;
            $("summary", danger)?.focus();
          } else {
            block.hidden = true;
            actions.hidden = false;
            unlink.focus({ preventScroll: true });
          }
        },
        "plain back",
      );
      const yes = btn(
        upstream ? "确认注销并解绑" : "确认解绑",
        async () => {
          yes.disabled = true;
          const token = flowToken;
          try {
            const result = await request<{
              disconnected: true;
              upstream_logout: string;
            }>(
              `/api/me/apps/${encodeURIComponent(slug)}?upstream_logout=${upstream ? "true" : "false"}`,
              "DELETE",
            );
            if (!box.open || token !== flowToken) return;
            account = null;
            updateHint();
            disconnected(
              "qr",
              result.upstream_logout === "unconfirmed"
                ? "已解绑本机连接，上游注销结果未确认。"
                : upstream
                  ? "已注销上游登录并解绑。"
                  : "已解绑，其他设备仍保持登录。",
            );
          } catch (e) {
            yes.disabled = false;
            if (!box.open || token !== flowToken) return;
            const err =
              e instanceof HttpError ? e : new HttpError(0, "TIMEOUT", "t");
            alertBar(err.message, () => void yes.click(), "重试");
          }
        },
        "primary destructive",
      );
      block.append(
        el(
          "p",
          upstream
            ? "将注销" +
                appLabel() +
                "的登录会话并解绑，其他设备可能需要重新登录。"
            : "仅删除 Hub 保存的登录密文，其他设备仍保持登录。",
        ),
        (() => {
          const r = el("div", "", "row");
          r.append(yes, back);
          return r;
        })(),
      );
      return block;
    }

    actions.append(check, unlink);
    const danger = el("details", "", "fold danger");
    const local = confirm(false);
    local.hidden = true;
    danger.append(el("summary", "同时注销上游登录"), confirm(true));
    danger.addEventListener("toggle", () => {
      if (danger.open) {
        local.hidden = true;
        actions.hidden = false;
      }
    });
    view.append(profile, actions, local, danger);
  }

  entry.addEventListener("click", () => {
    if (box.open) return;
    sessionAbort?.abort();
    sessionAbort = new AbortController();
    showDialog(box, entry);
    void load().catch(handleAsyncError);
  });
}
