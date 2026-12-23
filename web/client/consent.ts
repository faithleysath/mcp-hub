import { $, all } from "./ui";
const nonce = $("[data-nonce]").dataset.nonce;
if (nonce) {
  $("#invalid").hidden = true;
  for (const item of all("[data-value]"))
    item.textContent = decodeURIComponent(item.dataset.value!);
  $("#approve").hidden = false;
  const actions = Array.from(document.querySelectorAll("button"));
  for (const button of actions)
    button.addEventListener("click", async () => {
      for (const action of actions) action.disabled = true;
      try {
        const response = await fetch("/authorize", {
          method: "POST",
          body: new URLSearchParams({ nonce, decision: button.value }),
        });
        if (!response.ok) throw Error();
        const { redirectUrl } = await response.json();
        window.location.assign(redirectUrl);
      } catch {
        $("[role=alert]").textContent = "连接已失效，请从应用重新发起。";
      }
    });
}
