import { $, all, copy, problem, on, showDialog } from "./ui.js";
import { account } from "./account";
import { base, connect } from "./connect";
import { market } from "./market";
async function init() {
  for (const b of all(".copy"))
    copy(b, () => $("code", b.parentNode!).textContent);
  for (const b of all(".close")) on(b, () => b.closest("dialog")!.close());
  if ($("#guide")) {
    connect($("#help .connect"), base);
    on($("#guide"), (trigger) => showDialog($("#help"), trigger));
  }
  if ($("#wall,.detail")) market();
  if ($("#garden")) {
    addEventListener("pagehide", (e) => {
      if (e.persisted) document.body.hidden = true;
    });
    addEventListener("pageshow", (e) => {
      if (e.persisted) location.reload();
    });
    await account();
  }
}
init().catch(problem);
