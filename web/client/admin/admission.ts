import {
  el,
  row,
  input,
  button,
  confirmButton,
  vault,
  submitOnEnter,
} from "../ui.js";
import { api } from "./api";
import { step } from "./limits";
export async function admission(root: HTMLElement) {
  const invites = el("div"),
    safe = el("div"),
    allow = el("div"),
    users = el("div");
  let maxUses = 1;
  const note = input("备注", "", 160),
    expiry = input("到期时间");
  expiry.type = "datetime-local";
  const login = input("GitHub 登录名", "", 39);
  async function refresh() {
    const [codes, names, people]: Record<string, string>[][] =
      await Promise.all(["invites", "allowlist", "users"].map((p) => api(p)));
    function remove(label: string, path: string) {
      return confirmButton(label, async () => {
        await api(path, "DELETE");
        await refresh();
      });
    }
    invites.replaceChildren(
      ...codes
        .filter((c) => !c.revoked_at)
        .map((c) =>
          row(
            el("code", c.code_prefix + "…"),
            c.note,
            el("small", c.used_count + "/" + c.max_uses),
            c.expires_at ? new Date(c.expires_at).toLocaleString() : "长期",
            remove("撤销", "invites/" + c.code_hash),
          ),
        ),
    );
    allow.replaceChildren(
      ...names.map((n) =>
        row(
          "@" + n.github_login,
          n.note,
          remove("移除", "allowlist/" + n.github_login),
        ),
      ),
    );
    users.replaceChildren(
      ...people.map((u) => {
        const path = "users/" + u.id,
          active = u.status === "active";
        const toggle = button("@" + u.github_login, async () => {
          await api(path, "PATCH", { status: active ? "disabled" : "active" });
          await refresh();
        });
        toggle.setAttribute("role", "switch");
        toggle.setAttribute("aria-checked", String(active));
        const n = row(
          toggle,
          el(
            "span",
            { active: "已启用", pending: "待激活", disabled: "已封禁" }[
              u.status
            ],
            "pill",
          ),
          u.endpoints + " 个端点",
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
        return n;
      }),
    );
  }
  const people = el("section", "", "panel"),
    access = el("section", "", "panel");
  root.className = "dash people";
  people.append(el("h2", "成员与 API Key"), users);
  root.append(people, access);
  access.append(
    el("h2", "邀请码"),
    step("次数", 1, 100, (n) => (maxUses = n)),
    row(
      note,
      expiry,
      submitOnEnter(
        note,
        button(
          "生成邀请码",
          async () => {
            const data = await api("invites", "POST", {
              maxUses,
              note: note.value,
              expiresAt: expiry.value
                ? new Date(expiry.value).getTime()
                : undefined,
            });
            safe.append(vault(data.code));
            await refresh();
          },
          "primary",
        ),
      ),
    ),
    safe,
    invites,
    el("h2", "白名单"),
    row(
      login,
      submitOnEnter(
        login,
        button("添加", async () => {
          await api("allowlist", "POST", { login: login.value });
          login.value = "";
          await refresh();
        }),
      ),
    ),
    allow,
  );
  await refresh();
}
