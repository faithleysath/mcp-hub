import { $, all } from "./ui";
const page = $("[data-nonce]");
const nonce = page.dataset.nonce;
if (!nonce) $("#invalid").hidden = false;
else {
  for (const item of all("[data-value]"))
    item.textContent = decodeURIComponent(item.dataset.value!);
  page.classList.toggle(
    "long",
    Array.from($("#client").textContent).length > 16,
  );
  $("#approve").hidden = false;
  const host = $("#host");
  const address = host.parentElement!;
  if (address.scrollWidth > address.clientWidth) {
    address.tabIndex = 0;
    address.title = host.textContent;
  }
  const buttons = document.querySelectorAll("button");
  const status = $("#decision");
  for (const button of buttons)
    button.addEventListener("click", async () => {
      if (button.disabled) return;
      for (const action of buttons) action.disabled = true;
      const allow = button.value === "allow";
      const label = allow ? $("span", button) : button;
      page.dataset.state = allow ? "connecting" : "denied";
      if (allow) button.setAttribute("aria-busy", "true");
      label.textContent = allow ? "正在接线" : "已拒绝";
      status.textContent = allow ? "正在接线" : "已拒绝连接";
      try {
        const response = await fetch("/authorize", {
          method: "POST",
          body: new URLSearchParams({ nonce, decision: button.value }),
        });
        if (!response.ok) throw Error();
        const { redirectUrl } = await response.json();
        if (allow) {
          page.dataset.state = "connected";
          label.textContent = "已连接";
        }
        status.textContent = "已处理，正在返回应用…";
        window.location.assign(redirectUrl);
      } catch {
        page.dataset.state = "error";
        label.textContent = allow ? "允许连接" : "拒绝";
        status.textContent = "";
        $("[role=alert]").textContent = "连接已失效，请从应用重新发起。";
      } finally {
        button.removeAttribute("aria-busy");
      }
    });
}
