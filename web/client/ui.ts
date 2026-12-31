import { busyButton } from "./loading";
export const $ = <T extends HTMLElement = HTMLElement>(
  selector: string,
  root: ParentNode = document,
) => root.querySelector<T>(selector)!;
export const all = (selector: string, root: ParentNode = document) =>
  Array.from(root.querySelectorAll<HTMLElement>(selector));
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  text: string | number = "",
  cls = "",
) {
  const n = document.createElement(tag);
  n.textContent = String(text);
  n.className = cls;
  return n;
}
export function problem(error: unknown) {
  let box = $("#problem");
  if (!box) {
    box = el("div", "", "warn");
    box.id = "problem";
    box.setAttribute("role", "alert");
  }
  ($("dialog[open]") || $("#feedback") || $("main")).prepend(box);
  box.replaceChildren(
    (error instanceof Error && error.message) || "操作失败",
    button("刷新页面", () => location.reload()),
    button("关闭", () => box.remove()),
  );
}
export function on<T extends HTMLElement>(node: T, fn: (node: T) => unknown) {
  node.addEventListener("click", async () => {
    const action = node as HTMLElement & { disabled?: boolean };
    if (action.disabled) return;
    let finish: (() => void) | undefined;
    try {
      if (node.nextElementSibling?.classList.contains("action-error"))
        node.nextElementSibling.remove();
      const result = fn(node);
      if (result instanceof Promise) {
        action.disabled = true;
        const label = node.textContent.trim().replace(/^\+\s*/, "") || "复制";
        finish = busyButton(node, label);
        await result;
      }
    } catch (e) {
      const message = el(
        "span",
        e instanceof Error ? e.message : "操作失败",
        "action-error",
      );
      message.setAttribute("role", "alert");
      message.append(button("关闭", () => message.remove(), "plain"));
      node.after(message);
    } finally {
      if (finish) {
        finish();
        action.disabled = false;
      }
    }
  });
  return node;
}
export function button(
  label: string,
  fn: (b: HTMLButtonElement) => unknown,
  cls = "",
) {
  return on(el("button", label, cls), fn);
}
export function showDialog(
  box: HTMLDialogElement,
  trigger: HTMLElement | SVGElement,
  dismiss = () => box.close(),
) {
  if (box.open) return;
  const outside = (e: PointerEvent) => {
    const r = box.getBoundingClientRect();
    return (
      e.target === box &&
      (e.clientX < r.left ||
        e.clientX >= r.right ||
        e.clientY < r.top ||
        e.clientY >= r.bottom)
    );
  };
  let pointer: number | undefined;
  box.onpointerdown = (e) => {
    pointer = e.button === 0 && outside(e) ? e.pointerId : undefined;
  };
  box.onpointercancel = () => {
    pointer = undefined;
  };
  box.onpointerup = (e) => {
    if (pointer === e.pointerId && outside(e)) dismiss();
    pointer = undefined;
  };
  // Safari 点击按钮不一定聚焦；让 showModal 原生记录返回点，避免异步 close 抢焦点。
  trigger.focus({ preventScroll: true });
  try {
    box.showModal();
  } catch {
    trigger.classList.remove("selected");
    problem(Error("浏览器无法打开弹窗，请更新浏览器后重试"));
  }
}

export function segment(
  root: HTMLElement,
  labels: string[],
  selected: string,
  change: (v: string) => unknown,
) {
  const buttons = labels.map((label) =>
    button(label, () => {
      paint(label);
      return change(label);
    }),
  );
  function paint(value: string) {
    buttons.forEach((b, i) =>
      b.setAttribute("aria-pressed", String(labels[i] === value)),
    );
  }
  root.replaceChildren(...buttons);
  paint(selected);
  return buttons;
}
export function wrap(target: HTMLElement, text: string) {
  target.replaceChildren();
  text.split(/(?<=\/)(?!\/)/).forEach((part, i) => {
    if (i) target.append(el("wbr"));
    target.append(part);
  });
}
export function copy(b: HTMLElement, get: () => string | null) {
  const label = [...b.childNodes];
  let timer: number;
  return on(b, async () => {
    reset();
    const panel = b.closest(".connect");
    panel?.querySelector(".action-error")?.remove();
    const value = get();
    if (!value) throw Error("请先选择工具");
    clearTimeout(timer);
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      const code = b.parentElement?.querySelector("code");
      if (code?.textContent !== value) return;
      panel?.querySelector(".action-error")?.remove();
      window.getSelection()?.selectAllChildren(code);
      throw Error("复制失败，请手动复制");
    }
    b.textContent = "✓ 已复制";
    b.classList.add("ok");
    timer = setTimeout(reset, 1500);
  });
  function reset() {
    b.replaceChildren(...label);
    b.classList.remove("ok");
  }
}
