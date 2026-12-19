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
const box = document.querySelector("#feedback");
if (box) {
  const form = box.querySelector("form"),
    send = form.querySelector("button"),
    output = form.querySelector("output");
  let token = "",
    widget;
  const clear = () => {
    token = "";
    send.disabled = true;
  };
  function expand() {
    if (location.hash === "#feedback") box.open = true;
  }
  addEventListener("hashchange", expand);
  document.querySelector(".inbox").onclick = () => (box.open = true);
  box.addEventListener("toggle", () => {
    if (!box.open) return;
    const quota = document.querySelector("#quota");
    fetch("/api/feedback/quota")
      .then((r) => r.json())
      .then((q) => {
        quota.textContent = Number.isInteger(q.ai)
          ? "今日剩余：审校 " +
            q.ai +
            " 次 · 新建 " +
            q.issues +
            " 单 · MCP 新建 " +
            q.mcpIssues +
            " 单"
          : "额度暂不可用";
      })
      .catch(() => (quota.textContent = "额度暂不可用"));
    if (document.querySelector("#turnstile")) return;
    const script = document.createElement("script");
    script.id = "turnstile";
    script.src =
      "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    script.onerror = () =>
      (output.textContent = "验证组件加载失败，请刷新重试。");
    script.onload = () =>
      turnstile.ready(() => {
        widget = turnstile.render("#challenge", {
          sitekey: "0x4AAAAAAG3bnXcGNc081v37",
          size: "flexible",
          callback: (value) => {
            token = value;
            send.disabled = false;
          },
          "expired-callback": clear,
          "error-callback": () => {
            clear();
            output.textContent = "验证失败，请刷新重试。";
          },
        });
      });
    document.head.append(script);
  });
  expand();
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (!token) return;
    send.disabled = true;
    output.textContent = "正在审校…";
    try {
      const { service, kind, summary, detail } = form.elements;
      const res = await fetch("/api/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token,
          service: service.value,
          feedback: {
            kind: kind.value,
            summary: summary.value,
            detail: detail.value,
          },
        }),
      });
      const data = await res.json();
      output.textContent = data.message;
      if (data.number) {
        const a = document.createElement("a");
        a.href = data.url;
        a.textContent = " 查看 Issue ↗";
        output.append(a);
        form.reset();
      }
    } catch {
      output.textContent = "提交状态未知，请先查看 GitHub，避免重复提交。";
    } finally {
      clear();
      turnstile.reset(widget);
    }
  };
}
