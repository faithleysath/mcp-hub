const list = document.querySelector(".cards,.tools");
if (list) {
  const nodes = Array.from(list.children),
    sort = document.querySelector(".sort"),
    buttons = Array.from(sort.querySelectorAll("button"));
  const key = "usage-v1";
  let touched = !!(scrollY || location.hash);
  addEventListener(
    "scroll",
    () => {
      touched = true;
    },
    { once: true },
  );
  list.addEventListener(
    "toggle",
    () => {
      touched = true;
    },
    true,
  );
  function display(counts) {
    const scores = nodes.map((node) => {
      const s = list.dataset.service;
      const count = s
        ? counts[s]?.[node.dataset.tool]
        : Object.values(counts[node.dataset.slug] ?? {}).reduce(
            (a, b) => a + b,
            0,
          );
      if (Number.isSafeInteger(count) && count >= 5) {
        node.querySelector(".heat").textContent =
          "近 7 天 · " + count.toLocaleString() + " 次";
        return count;
      }
      return 0;
    });
    function order(hot) {
      buttons.forEach((b, i) =>
        b.setAttribute("aria-pressed", String(i === Number(!hot))),
      );
      const sorted = nodes.map((node, i) => ({ node, score: scores[i] }));
      if (hot) sorted.sort((a, b) => b.score - a.score);
      for (const { node } of sorted) list.append(node);
    }
    buttons.forEach(
      (b, i) =>
        (b.onclick = () => {
          order(!i);
          try {
            sessionStorage.setItem("sort", i ? "default" : "hot");
          } catch {}
        }),
    );
    let hot = true;
    try {
      hot = sessionStorage.getItem("sort") !== "default";
    } catch {}
    if (touched || scrollY || list.querySelector("[open]"))
      buttons.forEach((b, i) =>
        b.setAttribute("aria-pressed", String(i === 1)),
      );
    else order(hot);
    sort.hidden = false;
  }
  let cached;
  try {
    cached = JSON.parse(sessionStorage.getItem(key));
  } catch {}
  if (cached?.until > Date.now()) display(cached.counts);
  else
    fetch("/api/usage")
      .then((r) => {
        if (!r.ok) throw Error();
        return r.json();
      })
      .then((counts) => {
        display(counts);
        try {
          sessionStorage.setItem(
            key,
            JSON.stringify({ until: Date.now() + 300000, counts }),
          );
        } catch {}
      })
      .catch(() => {});
}
for (const card of document.querySelectorAll("article")) {
  const buttons = card.querySelectorAll(".tabs button");
  buttons.forEach(
    (button, i) =>
      (button.onclick = () => {
        card.querySelector(".bar b").textContent = button.textContent;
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
      const code = b.closest(".url,.cmd").querySelector("code:not([hidden])");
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
  function count() {
    const { summary, detail } = form.elements;
    const n = Array.from(summary.value + detail.value).length;
    form.querySelector("#counter").textContent = n + " / 600";
    detail.setCustomValidity(n > 600 || n < 12 ? "正文合计 12–600 字" : "");
  }
  form.oninput = count;
  count();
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
    script.onload = () => {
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
    };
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
        count();
      }
    } catch {
      output.textContent = "提交状态未知，请先查看 GitHub，避免重复提交。";
    } finally {
      clear();
      turnstile.reset(widget);
    }
  };
}

async function showAccount(panel) {
  const status = panel.querySelector("small");
  const fail = () => (status.textContent = "操作没有完成，请刷新后重试。");
  try {
    const res = await fetch("/api/me", { cache: "no-store" });
    if (res.status === 401) return;
    if (!res.ok) throw Error();
    const { login, remaining, csrf } = await res.json();
    panel.querySelector("#login").hidden = true;
    panel.querySelector("#member").hidden = false;
    panel.querySelector("#balance").textContent =
      `@${login} · 本分钟剩余 ${remaining.minute} 次 · 本 10 秒剩余 ${remaining.burst} 次`;
    const action = (button, path, method) =>
      (button.onclick = async () => {
        button.disabled = true;
        try {
          const result = await fetch(path, {
            method,
            headers: { "X-CSRF-Token": csrf },
          });
          if (!result.ok) throw Error();
          location.reload();
        } catch {
          button.disabled = false;
          fail();
        }
      });
    action(panel.querySelector("#logout"), "/auth/logout", "POST");
    panel.querySelector("#copy-endpoint").onclick = async () => {
      try {
        await navigator.clipboard.writeText(
          panel.querySelector("#endpoint").textContent,
        );
        status.textContent = "已复制，粘贴到 MCP 客户端后按提示授权。";
      } catch {
        status.textContent = "请手动复制上方地址。";
      }
    };
    const grants = await fetch("/api/me/grants", { cache: "no-store" });
    if (!grants.ok) throw Error();
    const rows = await grants.json(),
      box = panel.querySelector("#grants");
    if (!rows.length) box.textContent = "还没有授权应用。";
    for (const grant of rows) {
      const row = document.createElement("p"),
        button = document.createElement("button");
      button.textContent = "撤销";
      action(
        button,
        "/api/me/grants/" + encodeURIComponent(grant.id),
        "DELETE",
      );
      row.append(
        grant.client_id + " · " + new Date(grant.created_at).toLocaleString(),
        button,
      );
      box.append(row);
    }
  } catch {
    fail();
  }
}
const accountPanel = document.querySelector("#account");
if (accountPanel) void showAccount(accountPanel);
