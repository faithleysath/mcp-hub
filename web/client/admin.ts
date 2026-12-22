import "./jitless";
import { $, el, segment, problem } from "./ui.js";
const view = $("#view");
import { dirty, settings } from "./admin/limits";
import { overview } from "./admin/overview";
import { admission } from "./admin/admission";
import { audit } from "./admin/audit";
const pages: Record<string, (root: HTMLElement) => Promise<void>> = {
  运行监控: overview,
  定价与额度: (root) => settings(root, false),
  成员与密钥: admission,
  变更记录: audit,
};
function navigate(label: string) {
  const root = el("div");
  view.replaceChildren(root);
  segment($("#tabs"), Object.keys(pages), label, (next) => {
    if (dirty && next === label) return;
    if (dirty) {
      problem(Error("请先保存或撤销修改"));
      for (const b of $("#tabs").children)
        b.setAttribute("aria-pressed", String(b.textContent === label));
      return;
    }
    navigate(next);
  });
  pages[label](root).catch(problem);
}
navigate("运行监控");
