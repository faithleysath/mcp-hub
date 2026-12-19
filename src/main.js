for (const card of document.querySelectorAll("article")) {
  const buttons = card.querySelectorAll(".tabs button");
  buttons.forEach(
    (button, i) =>
      (button.onclick = () => {
        buttons.forEach((b) =>
          b.setAttribute("aria-pressed", String(b === button)),
        );
        card
          .querySelectorAll(".cmd code")
          .forEach((c, j) => (c.hidden = i !== j));
      }),
  );
  for (const b of card.querySelectorAll(".copy")) {
    const original = b.textContent;
    b.onclick = async () => {
      const code = b.parentElement.querySelector("code:not([hidden])");
      try {
        await navigator.clipboard.writeText(code.textContent);
        b.textContent = "已复制 ✓";
      } catch {
        const range = document.createRange();
        range.selectNodeContents(code);
        getSelection().removeAllRanges();
        getSelection().addRange(range);
        b.textContent = "请手动复制";
      }
      setTimeout(() => (b.textContent = original), 1800);
    };
  }
}
async function check() {
  const h = await fetch("/api/catalog")
    .then((r) => r.json())
    .catch(() => null);
  for (const el of document.querySelectorAll(".status")) {
    const article = el.closest("article");
    const ok = article
      ? h?.services?.find((s) => s.slug === article.dataset.slug)?.ok
      : h?.ok;
    el.dataset.online = String(ok);
    el.textContent = ok
      ? article
        ? "在线"
        : "服务在线"
      : ok === false
        ? "暂不可用"
        : "状态未知";
  }
}
check();
