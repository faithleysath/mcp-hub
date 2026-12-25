import { $, all } from "./ui";
const page = $("[data-nonce]");
const nonce = page.dataset.nonce;
$("#fallback").hidden = true;
if (!nonce) $("#invalid").hidden = false;
else {
  for (const item of all("[data-value]"))
    item.textContent = decodeURIComponent(item.dataset.value!);
  page.classList.toggle(
    "long",
    Array.from($("#client").textContent).length > 16,
  );
  $("#approve").hidden = false;
  const buttons = document.querySelectorAll("button");
  const status = $("#decision");
  for (const button of buttons)
    button.addEventListener("click", async () => {
      if (button.disabled) return;
      for (const action of buttons) action.disabled = true;
      const allow = button.value === "allow";
      const label = allow ? $("span", button) : button;
      page.dataset.state = allow ? "connecting" : "denying";
      button.setAttribute("aria-busy", "true");
      label.textContent = allow ? "正在接线" : "正在拒绝";
      status.textContent = label.textContent;
      let expired = false;
      try {
        const response = await fetch("/authorize", {
          method: "POST",
          signal: AbortSignal.timeout(10_000),
          body: new URLSearchParams({ nonce, decision: button.value }),
        });
        if (!response.ok) {
          expired = response.status === 403 || response.status === 409;
          throw Error();
        }
        const { redirectUrl } = await response.json();
        page.dataset.state = allow ? "connected" : "denied";
        label.textContent = allow ? "已连接" : "已拒绝";
        status.textContent = "已处理，正在返回应用…";
        window.location.assign(redirectUrl);
      } catch {
        page.dataset.state = "error";
        $("#approve").hidden = true;
        $("#failed").hidden = false;
        $("[role=alert]").textContent = expired
          ? "连接已失效，请从应用重新发起"
          : "暂时无法确认连接结果";
        $("#failed a").focus();
      } finally {
        button.removeAttribute("aria-busy");
      }
    });
}
