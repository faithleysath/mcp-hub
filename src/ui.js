export const $ = (selector, root = document) => root.querySelector(selector);
export const all = (selector, root = document) =>
  Array.from(root.querySelectorAll(selector));
export function el(tag, text = "", cls = "") {
  const n = document.createElement(tag);
  n.textContent = text;
  n.className = cls;
  return n;
}
export function row(...nodes) {
  const n = el("div", "", "row");
  n.append(...nodes);
  return n;
}
export function input(label, value = "", max = 64) {
  const n = el("input");
  n.type = "text";
  n.placeholder = label;
  n.setAttribute("aria-label", label);
  n.value = value;
  n.maxLength = max;
  return n;
}
export function problem(error) {
  let box = $("#problem");
  if (!box) {
    box = el("div", "", "warn");
    box.id = "problem";
    box.setAttribute("role", "alert");
  }
  ($("dialog[open]") || document.body).append(box);
  box.replaceChildren(
    error.message || "操作失败",
    button("刷新页面", () => location.reload()),
    button("关闭", () => box.remove()),
  );
}
export function on(node, fn) {
  node.addEventListener("click", async () => {
    if (node.disabled) return;
    try {
      const result = fn(node);
      if (result instanceof Promise) {
        node.disabled = true;
        await result;
      }
    } catch (e) {
      problem(e);
    } finally {
      node.disabled = false;
    }
  });
  return node;
}
export function button(label, fn, cls = "") {
  return on(el("button", label, cls), fn);
}
export function confirmButton(label, fn) {
  let timeout;
  return button(
    label,
    (b) => {
      if (timeout) {
        clearTimeout(timeout);
        timeout = null;
        b.textContent = label;
        return fn();
      }
      b.textContent = "确认" + label + "？";
      timeout = setTimeout(() => {
        timeout = null;
        b.textContent = label;
      }, 4000);
    },
    "danger",
  );
}
export function segment(root, labels, selected, change) {
  const buttons = labels.map((label) =>
    button(label, () => {
      paint(label);
      return change(label);
    }),
  );
  function paint(value) {
    buttons.forEach((b, i) =>
      b.setAttribute("aria-pressed", labels[i] === value),
    );
  }
  root.replaceChildren(...buttons);
  paint(selected);
}
export function copy(b, get) {
  const label = [...b.childNodes];
  let timer;
  return on(b, async () => {
    const value = get();
    if (!value) throw Error("请先选择工具");
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      throw Error("复制失败，请手动复制");
    }
    b.textContent = "✓ 已复制";
    b.classList.add("ok");
    clearTimeout(timer);
    timer = setTimeout(() => {
      b.replaceChildren(...label);
      b.classList.remove("ok");
    }, 1500);
  });
}
export function vault(value) {
  const n = row(
    el("strong", "仅显示一次"),
    el("code", value),
    copy(el("button", "复制"), () => value),
    button("收起", () => n.remove()),
  );
  n.classList.add("vault");
  return n;
}
