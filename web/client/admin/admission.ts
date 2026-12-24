import { el, row, input, button, confirmButton } from "../ui.js";
import { readRegion } from "../loading";
import { api } from "./api";

export async function admission(root: HTMLElement) {
  const users = el("div");
  function refresh(confirmed = true) {
    return readRegion(users, "读取成员", () => api("users"), renderPeople, {
      skeleton: !confirmed,
      confirmed,
    });
  }
  function renderPeople(people: Record<string, string>[]) {
    if (!people.length) {
      users.replaceChildren(el("p", "暂无成员"));
      return;
    }
    function remove(label: string, path: string) {
      return confirmButton(label, async () => {
        await api(path, "DELETE");
        await refresh();
      });
    }
    users.replaceChildren(
      ...people.map((u) => {
        const path = "users/" + u.id,
          active = u.status === "active";
        const toggle = button("@" + u.github_login, async () => {
          await api(path, "PATCH", {
            status: active ? "disabled" : "active",
          });
          await refresh();
        });
        toggle.setAttribute("role", "switch");
        toggle.setAttribute("aria-checked", String(active));
        const n = row(
          toggle,
          el(
            "span",
            { active: "已启用", disabled: "已封禁" }[u.status],
            "pill",
          ),
          u.endpoints + " 个端点",
          el("strong", u.balance + " Credits"),
        );
        const count = u.active_keys + " 把 Key";
        if (Number(u.active_keys)) {
          const details = el("details", "", "fold");
          const actions = row();
          for (const k of JSON.parse(u.keys_json))
            actions.append(remove("吊销 " + k.prefix, "keys/" + k.id));
          actions.append(remove("吊销全部 Key", path + "/keys"));
          details.append(el("summary", count), actions);
          n.append(details);
        } else n.append(count);
        const details = el("details", "", "fold"),
          amount = input("充正扣负"),
          reason = input("调整原因（必填）", "", 160);
        amount.type = "number";
        let key = crypto.randomUUID();
        const review = el("div");
        function reset() {
          key = crypto.randomUUID();
          review.replaceChildren();
        }
        amount.oninput = reason.oninput = reset;
        details.append(
          el("summary", "人工充扣"),
          row(
            amount,
            reason,
            button("核对", () => {
              const delta = amount.valueAsNumber,
                note = reason.value.trim();
              if (!Number.isSafeInteger(delta) || !delta || !note)
                throw Error("请输入非零整数和调整原因");
              review.replaceChildren(
                row(
                  el(
                    "strong",
                    "@" +
                      u.github_login +
                      " · " +
                      (delta > 0 ? "+" : "") +
                      delta +
                      " Credits · " +
                      note,
                  ),
                  button(
                    "确认充扣",
                    async () => {
                      await api(path + "/credits", "POST", {
                        delta,
                        reason: note,
                        idempotencyKey: key,
                      });
                      await refresh();
                    },
                    "primary",
                  ),
                ),
              );
            }),
          ),
          review,
        );
        n.append(details);
        return n;
      }),
    );
  }
  const people = el("section", "", "panel");
  people.append(el("h2", "成员与 API Key"), users);
  root.append(people);
  await refresh(false);
}
