import "./jitless";
import { $, all, copy, problem, on, showDialog } from "./ui.js";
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
  }
  const states = await api("/api/services");
  if ($("#guide")) {
    const online = all(".flower").filter(
      (a) =>
        states[(a as HTMLAnchorElement).pathname.split("/").pop()!]?.status ===
        "online",
    );
    $("#online").textContent = String(online.length);
    $("#total").textContent = String(
      online.reduce((sum, a) => sum + Number(a.dataset.count), 0),
    );
  }
  if ($("#wall,.detail")) await market(states);
  if ($("#account")) {
    await session();
    await account($("#account"), states);
  }
}
addEventListener("pageshow", (e) => {
  if (e.persisted) location.reload();
});
init().catch(problem);
