import { busyButton } from "./loading";
import { $, showDialog, button } from "./ui.js";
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
  const status = $("#verification");
  let done = () => {};
  function verify() {
    done();
    token = "";
    send.disabled = true;
    status.replaceChildren();
    done = busyButton(send, "验证反馈", status);
  }
  function retry() {
    if (sending) return true;
    done();
    token = "";
    send.disabled = true;
    const again = button(
      "重新验证",
      () => {
        if (widget) {
          verify();
          turnstile.reset(widget);
        } else {
          $("#turnstile").remove();
          openFeedback();
        }
      },
      "plain",
    );
    again.type = "button";
    status.replaceChildren("验证失败，", again);
    return true;
  }
  function expand() {
    if (location.hash === "#feedback") openFeedback();
  }
  addEventListener("hashchange", expand);
  $(".inbox").addEventListener("click", openFeedback);
  function openFeedback() {
    showDialog(box!, $(".inbox"));
    if (document.querySelector("#turnstile")) return;
    verify();
    const script = document.createElement("script");
    script.id = "turnstile";
    script.src =
      "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    script.onerror = retry;
    script.onload = () => {
      widget = turnstile.render("#challenge", {
        sitekey: "0x4AAAAAAG3bnXcGNc081v37",
        size: "flexible",
        appearance: "interaction-only",
        "before-interactive-callback": () => {
          if (sending) return;
          done();
          status.textContent = "请完成上方验证";
        },
        callback: (value: string) => {
          if (sending) return;
          done();
          status.replaceChildren();
          token = value;
          send.disabled = false;
        },
        "expired-callback": () => {
          if (!sending) {
            verify();
            turnstile.reset(widget);
          }
        },
        "error-callback": retry,
      });
    };
    document.head.append(script);
  }
  expand();
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!token || sending) return;
    sending = send.disabled = true;
    output.replaceChildren();
    output.classList.remove("drawn");
    const fields = form.querySelectorAll<
      HTMLInputElement | HTMLTextAreaElement
    >("input,textarea");
    for (const field of fields) field.disabled = true;
    const finish = busyButton(send, "提交公开反馈", status);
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
      if (!data.message) throw Error();
      if (data.number) {
        form.reset();
        count();
      }
      output.textContent = data.message;
      if (data.number) {
        const a = document.createElement("a");
        a.href = data.url;
        a.textContent = " 查看 Issue ↗";
        output.append(a);
        output.classList.add("drawn");
      }
    } catch {
      output.textContent = "提交状态未知，请先查看 GitHub，避免重复提交。";
    } finally {
      finish();
      for (const field of fields) field.disabled = false;
      sending = false;
      verify();
      turnstile.reset(widget);
    }
  });
}
