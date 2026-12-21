import { $, showDialog } from "./ui.js";
declare const turnstile: {
  render(id: string, options: Record<string, unknown>): string;
  reset(id: string): void;
};
const box = document.querySelector<HTMLDialogElement>("#feedback");
if (box) {
  const form = box!.querySelector("form")!,
    send = form.querySelector("button")!,
    output = form.querySelector("output")!;
  function count() {
    const { summary, detail } = form.elements as HTMLFormControlsCollection & {
      summary: HTMLInputElement;
      detail: HTMLTextAreaElement;
    };
    const n = Array.from(summary.value + detail.value).length;
    form.querySelector("#counter")!.textContent = n + " / 600";
    detail.setCustomValidity(n > 600 || n < 12 ? "正文合计 12–600 字" : "");
  }
  form.addEventListener("input", count);
  count();
  let sending = false,
    token = "",
    widget: string;
  const clear = () => {
    token = "";
    send.disabled = true;
  };
  function expand() {
    if (location.hash === "#feedback") openFeedback();
  }
  addEventListener("hashchange", expand);
  $(".inbox").addEventListener("click", openFeedback);
  function openFeedback() {
    showDialog(box!, $(".inbox"));
    const quota = document.querySelector("#quota")!;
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
        callback: (value: string) => {
          token = value;
          send.disabled = sending;
        },
        "expired-callback": clear,
        "error-callback": () => {
          clear();
          output.textContent = "验证失败，请刷新重试。";
        },
      });
    };
    document.head.append(script);
  }
  expand();
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!token || sending) return;
    sending = send.disabled = true;
    output.textContent = "正在审校…";
    try {
      const { service, kind, summary, detail } =
        form.elements as HTMLFormControlsCollection &
          Record<"service" | "kind" | "summary" | "detail", HTMLInputElement>;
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
      sending = false;
      clear();
      turnstile.reset(widget);
    }
  });
}
