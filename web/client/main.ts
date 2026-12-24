import "./jitless";
import { readRegion } from "./loading";
import { $, all, el, copy, problem, on, showDialog } from "./ui.js";
import { account, session } from "./account";
import { base, connect } from "./connect";
import { market } from "./market";
async function init() {
  for (const b of all(".copy"))
    copy(b, () => $("code", b.parentNode!).textContent);
  for (const b of all(".close")) on(b, () => b.closest("dialog")!.close());
  if ($("#guide")) {
    connect($("#help .connect"), base);
    on($("#guide"), (trigger) => showDialog($("#help"), trigger));
    const live = $<HTMLElement>(".live").dataset;
    $(".live").replaceChildren(
      el("i"),
      live.count + " 个服务",
      el("em", "/"),
      live.total + " 个工具",
    );
  }
  if ($("#wall,.detail")) market();
  if ($("#account")) {
    const root = $("#account");
    readRegion(
      root,
      "读取账号",
      session,
      () => {
        account(root).catch(problem);
      },
      { slot: $("#space-note") },
    );
  }
}
addEventListener("pageshow", (e) => {
  if (e.persisted) location.reload();
});
init().catch(problem);
