import { $, button, el, input, row, submitOnEnter } from "./ui";
import { api } from "./account";
export const catalogInfo = () =>
  Array.from(
    $<HTMLTemplateElement>("#services").content.querySelectorAll("a"),
  ).map((a) => ({
    slug: a.dataset.slug!,
    title: a.textContent.trim(),
    link: a.cloneNode(true),
    count: a.dataset.count!,
  }));
export function toggle(
  label: string,
  active: boolean,
  change: () => Promise<void>,
) {
  const b = button("", change);
  b.setAttribute("role", "switch");
  b.setAttribute("aria-checked", String(active));
  b.setAttribute("aria-label", label);
  return b;
}
export async function settings(root: HTMLElement) {
  const [health, config] = await Promise.all([
    api("/api/me/services"),
    api("/api/me/config"),
  ]);
  const title = row(
    el("h2", "服务状态"),
    button("重新检查 ↗", () => settings(root), "plain blue"),
  );
  title.classList.add("spread");
  const healthList = el("div", "", "health");
  for (const s of catalogInfo()) {
    const line = el("div", "", "healthrow"),
      active = config.services[s.slug]?.enabled !== false;
    const ok = health[s.slug]?.ok,
      media = s.slug === "bilibili" ? health["bilibili-media"]?.ok : true;
    line.append(
      s.link,
      el(
        "span",
        !active ? "已关闭" : !ok ? "服务异常" : !media ? "媒体异常" : "在线",
        "tag status " + (active && ok && media ? "online" : ""),
      ),
      el("small", s.count + " 个工具"),
      toggle(s.title, active, async () => {
        config.services[s.slug] = {
          ...config.services[s.slug],
          enabled: !active,
        };
        await api("/api/me/config", "PUT", config);
        await settings(root);
      }),
    );
    healthList.append(line);
  }
  const model = input("Workers AI 模型", config.models.digest, 128);
  const save = button(
    "保存",
    async () => {
      await api("/api/me/config", "PUT", {
        ...config,
        models: { digest: model.value.trim() },
      });
      await settings(root);
    },
    "primary",
  );
  root.replaceChildren(
    title,
    healthList,
    el("h2", "章节梗概 · Workers AI", "group-title"),
    row(model, submitOnEnter(model, save)),
  );
}
