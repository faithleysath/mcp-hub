import { busyButton } from "./loading";
import { $, all, wrap } from "./ui";
const nonce = $("[data-nonce]").dataset.nonce;
if (!nonce) $("#invalid").hidden = false;
else {
  for (const item of all("[data-value]")) {
    const value = decodeURIComponent(item.dataset.value!);
    if (item.tagName === "CODE") wrap(item, value);
    else item.textContent = value;
  }
  $("#approve").hidden = false;
  const actions = Array.from(document.querySelectorAll("button"));
  for (const button of actions)
    button.addEventListener("click", async () => {
      if (button.disabled) return;
      const status = $("#decision");
      const finish = busyButton(
        button,
        button.value === "allow" ? "允许连接" : "拒绝连接",
        status,
      );
      for (const action of actions) action.disabled = true;
      try {
        const response = await fetch("/authorize", {
          method: "POST",
          body: new URLSearchParams({ nonce, decision: button.value }),
        });
        if (!response.ok) throw Error();
        const { redirectUrl } = await response.json();
        finish();
        status.textContent = "已处理，正在返回应用…";
        status.classList.add("drawn");
        window.location.assign(redirectUrl);
      } catch {
        finish();
        $("[role=alert]").textContent = "连接已失效，请从应用重新发起。";
      }
    });
}
