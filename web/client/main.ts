import "./jitless";
import { readRegion } from "./loading";
import { $, all, el, copy, problem, on, showDialog } from "./ui.js";
import "./feedback";
import { account, session, api } from "./account";
import { base, connect } from "./connect";
import { market } from "./market";
async function init() {
  for (const b of all(".copy"))
    copy(b, () => $("code", b.parentNode!).textContent);
  for (const b of all(".close")) on(b, () => b.closest("dialog")!.close());
  if ($("#guide")) {
    connect($("#help .connect"), base);
    on($("#guide"), (trigger) => showDialog($("#help"), trigger));
    const live = $(".live");
    readRegion(
      live,
      "核对服务状态",
      () => api("/api/services"),
      (states) => {
        const online = all(".flower").filter(
          (a) =>
            states[(a as HTMLAnchorElement).pathname.split("/").pop()!]
              ?.status === "online",
        );
        live.replaceChildren(
          el("i"),
          online.length + " 个服务在线",
          el("em", "/"),
          online.reduce((sum, a) => sum + Number(a.dataset.count), 0) +
            " 个工具",
        );
      },
      { slot: live },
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
