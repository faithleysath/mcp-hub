import { drawing, type Flower } from "./drawing";
import { $, problem } from "./ui";
type Grant = {
  id: string;
  name: string;
  created_at: number;
  last_used_at: number | null;
};
export async function account() {
  const garden = document.querySelector<SVGSVGElement>("#garden")!,
    art = drawing(garden),
    card = $<HTMLDialogElement>("#card"),
    mobile = matchMedia("(max-width:700px)"),
    still = matchMedia("(prefers-reduced-motion:reduce)");
  let clients: Flower[] = [],
    guest = true,
    page = 0,
    deadline = 0,
    chosen: Flower | null = null,
    csrf = "",
    busy = false,
    pollUntil = 0,
    refreshing = false,
    revision = 0;
  let noticeTimer: number, wagTimer: number, petTimer: number;
  const pageSize = 6;
  function note(message: string) {
    if (card.open) return;
    clearTimeout(noticeTimer);
    $("#note span").textContent = message;
    $("#note").hidden = false;
    noticeTimer = setTimeout(() => ($("#note").hidden = true), 3000);
  }
  const pad = (n: number) => String(n).padStart(2, "0");
  function date(t: number) {
    const d = new Date(t);
    return `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())}  ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  function ago(t: number) {
    const minutes = Math.floor((Date.now() - t) / 60000);
    return minutes < 1
      ? "刚刚"
      : minutes < 60
        ? `${minutes} 分钟前`
        : minutes < 1440
          ? `${Math.floor(minutes / 60)} 小时前`
          : `${Math.floor(minutes / 1440)} 天前`;
  }
  function render(born?: string) {
    const count = clients.length;
    $("#auth").hidden = false;
    $("#auth").textContent = guest ? "登录" : "退出";
    $("#avatar").toggleAttribute("hidden", guest);
    $("#signIn").hidden = !guest;
    $("#seed").hidden = guest || !!deadline;
    $("#pair").hidden = !deadline;
    $("#seed span").textContent = count ? "种一朵新花" : "种下第一朵花";
    const summary = $("#summary");
    if (guest) summary.textContent = "黑猫在等你。登录后查看你的接线花园。";
    else if (deadline)
      summary.textContent = "10 分钟内仅限 1 个新客户端，接入后自动关闭。";
    else if (!count)
      summary.textContent = "还没有授权，种下第一朵花来连接客户端。";
    else {
      const b = document.createElement("b");
      b.textContent = String(count);
      summary.replaceChildren("已授权 ", b, " 个客户端 · 点花查看详情");
    }
    const total = Math.max(
      1,
      Math.ceil((count + Number(!!deadline)) / pageSize),
    );
    page = Math.min(page, total - 1);
    $("#pages").hidden = total < 2 || !!deadline;
    $("#pages span").textContent = `${page + 1} / ${total}`;
    $<HTMLButtonElement>("#prev").disabled = !page;
    $<HTMLButtonElement>("#next").disabled = page === total - 1;
    art.draw(
      clients.slice(page * pageSize, (page + 1) * pageSize),
      mobile.matches,
      !!deadline,
      guest,
      born,
    );
  }
  function wag() {
    const el = $(".keeper");
    if (el.classList.contains("curious")) return;
    el.classList.add("curious");
    clearTimeout(wagTimer);
    wagTimer = setTimeout(() => el.classList.remove("curious"), 960);
  }
  function look(x: number, y: number) {
    if (still.matches || card.open) return;
    const rect = $(".face").getBoundingClientRect();
    const dx = x - rect.left - rect.width / 2,
      dy = y - rect.top - rect.height / 2;
    const scale = Math.max(75, Math.hypot(dx, dy));
    document
      .querySelectorAll(".pupil")
      .forEach((el) =>
        el.setAttribute(
          "transform",
          `translate(${(dx / scale) * 11} ${(dy / scale) * 5})`,
        ),
      );
  }
  function pet() {
    const el = $(".cat");
    el.classList.add("happy");
    wag();
    clearTimeout(petTimer);
    petTimer = setTimeout(() => el.classList.remove("happy"), 910);
  }
  document.addEventListener("pointermove", (e) => {
    if (e.pointerType === "mouse") look(e.clientX, e.clientY);
  });
  garden.addEventListener("pointerover", (e) => {
    if ((e.target as Element).closest(".flower,.keeper")) wag();
  });
  garden.addEventListener("keydown", (e) => {
    if ((e.key === "Enter" || e.key === " ") && !e.repeat) {
      e.preventDefault();
      e.target!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    }
  });
  garden.addEventListener("click", (e) => {
    const flower = (e.target as Element).closest<SVGGElement>(".flower");
    if (!flower) {
      if ((e.target as Element).closest(".keeper")) pet();
      return;
    }
    const data = clients.find((c) => c.id === flower.parentElement!.dataset.id);
    if (busy || !data || card.open || $(".leaving")) return;
    clearTimeout(noticeTimer);
    $("#note").hidden = true;
    chosen = data;
    const {
      e: x,
      f: y,
      a,
      b,
    } = flower.querySelector<SVGGElement>(".crown")!.getScreenCTM()!;
    look(x, y);
    wag();
    flower.focus({ preventScroll: true });
    $(".selected")?.classList.remove("selected");
    flower.parentElement!.classList.add("selected");
    const slot = flower.parentElement!.dataset.slot!;
    card.dataset.slot = slot;
    // Allow space for the petals, the paper tip and the viewport gutter.
    const clearance = 264 + 26 + 84 * Math.hypot(a, b);
    const above = y >= clearance,
      below = innerHeight - y >= clearance;
    const topRow = slot === "2" || slot === "3";
    if (slot !== "5" && above && (topRow || !below))
      card.dataset.placement = "above";
    else if (slot !== "5" && below) card.dataset.placement = "below";
    else card.dataset.placement = x < innerWidth / 2 ? "right" : "left";

    $("#info").hidden = false;
    $("#confirm").hidden = true;
    document.querySelector<SVGSVGElement>("#sample")!.removeAttribute("hidden");
    document.querySelector<SVGSVGElement>("#sample")!.replaceChildren();
    art.bloom(document.querySelector<SVGSVGElement>("#sample")!, data.kind);
    $("#detailTitle").textContent = data.name;
    $("#first").textContent = date(data.first);
    $("#recent").textContent = data.last ? ago(data.last) : "暂无调用";
    $("#recent").title = data.last ? date(data.last) : "";
    $("#status").textContent = data.quiet
      ? "已授权 · 休眠中"
      : "已授权 · 活跃中";
    card.showModal();
  });
  $("#close").addEventListener("click", () => card.close());
  card.addEventListener("close", () => {
    if (!card.open) $(".selected")?.classList.remove("selected");
  });
  card.addEventListener("click", (e) => {
    if (e.target !== card) return;
    const r = card.getBoundingClientRect();
    if (
      e.clientX < r.left ||
      e.clientX > r.right ||
      e.clientY < r.top ||
      e.clientY > r.bottom
    )
      card.close();
  });
  let touchY: number | null = null;
  card.addEventListener(
    "touchstart",
    (e) => {
      touchY =
        e.touches[0].clientY - card.getBoundingClientRect().top < 50
          ? e.touches[0].clientY
          : null;
    },
    { passive: true },
  );
  card.addEventListener("touchend", (e) => {
    if (touchY !== null && e.changedTouches[0].clientY - touchY > 65)
      card.close();
  });
  $("#cut").addEventListener("click", () => {
    $("#info").hidden = true;
    $("#confirm").hidden = false;
    $("#cancel").focus();
  });
  $("#cancel").addEventListener("click", () => {
    $("#info").hidden = false;
    $("#confirm").hidden = true;
    $("#cut").focus();
  });

  async function api<T>(
    path: string,
    method = "GET",
    body?: object,
  ): Promise<T> {
    const res = await fetch(path, {
      method,
      headers:
        method === "GET"
          ? {}
          : { "X-CSRF-Token": csrf, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });
    if (res.status === 401) {
      guest = true;
      csrf = "";
      clients = [];
      deadline = pollUntil = 0;
      card.close();
      render();
      throw Error("请重新登录");
    }
    if (!res.ok) throw Error("花园暂时无法连接，请刷新重试");
    return res.status === 204 ? (undefined as T) : res.json();
  }
  function tick() {
    if (!deadline) return;
    const s = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    $("#clock").textContent = pad(Math.floor(s / 60)) + ":" + pad(s % 60);
    if (deadline && !s) {
      pollUntil = 0;
      deadline = 0;
      render();
      note("配对已超时，可以重新开启");
    }
  }
  async function refresh() {
    if (guest || busy || refreshing || card.open) return;
    refreshing = true;
    const version = revision;
    try {
      const [{ expires_at }, rows] = await Promise.all([
        api<{ expires_at: number }>("/api/me/pairing"),
        api<Grant[]>("/api/me/grants"),
      ]);
      if (version !== revision || card.open) return;
      const born =
        clients.length < rows.length && pollUntil ? rows.at(-1)?.id : undefined;
      const next = rows.map(
        ({ id, name, created_at: first, last_used_at: last }, i) => ({
          id,
          name,
          first,
          last,
          kind: i % 6,
          quiet: Date.now() - (last ?? first) > 864000000,
        }),
      );
      if (
        !$("#auth").hidden &&
        expires_at === deadline &&
        JSON.stringify(next) === JSON.stringify(clients)
      )
        return;
      if (deadline && !expires_at) note("配对窗口已关闭");
      // Registration consumes the window before the OAuth consent is granted.
      deadline = expires_at;
      if (deadline) pollUntil = deadline;
      clients = next;
      if (deadline || born)
        page = Math.floor(
          (clients.length - (born && !deadline ? 1 : 0)) / pageSize,
        );
      tick();
      render(born);
      if (born) {
        wag();
        pollUntil = deadline;
        note("新客户端已授权");
      }
    } finally {
      refreshing = false;
    }
  }
  function action(id: string, fn: () => Promise<void>) {
    const button = $<HTMLButtonElement>(id);
    button.addEventListener("click", async () => {
      if (busy) return;
      busy = button.disabled = true;
      revision++;
      try {
        await fn();
      } catch {
        card.close();
        if (!guest) problem(Error("操作未确认，请刷新花园查看最新状态"));
      } finally {
        busy = button.disabled = false;
      }
    });
  }
  action("#revoke", async () => {
    const data = chosen;
    if (!data) return;
    await api("/api/me/grants/" + encodeURIComponent(data.id), "DELETE");
    card.close();
    const plant = garden.querySelector(
      '[data-id="' + CSS.escape(data.id) + '"]',
    );
    plant?.classList.add("leaving");
    plant?.querySelector(".flower")?.setAttribute("tabindex", "-1");
    if (!still.matches)
      await new Promise((resolve) => setTimeout(resolve, 690));
    clients = clients.filter((c) => c !== data);
    render();
    note("已撤销该客户端的授权");
    $(deadline ? "#stop" : "#seed").focus({ preventScroll: true });
  });
  async function pair(open: boolean) {
    const { expires_at } = await api<{ expires_at: number }>(
      "/api/me/pairing",
      "PUT",
      { open },
    );
    pollUntil = deadline = expires_at;
    if (open) page = Math.floor(clients.length / pageSize);
    else note("配对窗口已关闭");
    tick();
    render();
    $(open ? "#copy" : "#seed").focus({ preventScroll: true });
  }
  action("#seed", () => pair(true));
  action("#stop", () => pair(false));
  $("#copy").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText($("#url").textContent);
      note("接入地址已复制");
    } catch {
      const r = document.createRange();
      r.selectNodeContents($("#url"));
      getSelection()!.removeAllRanges();
      getSelection()!.addRange(r);
      let ok = false;
      try {
        ok = document.execCommand("copy");
      } catch {}
      note(ok ? "接入地址已复制" : "已选中地址，请手动复制");
    }
  });
  $("#prev").addEventListener("click", () => {
    page--;
    render();
  });
  $("#next").addEventListener("click", () => {
    page++;
    render();
  });

  $("#retry").addEventListener("click", () => location.reload());
  const login = () => location.assign("/auth/github");
  $("#signIn").addEventListener("click", login);
  action("#auth", async () => {
    if (guest) return login();
    await api("/auth/logout", "POST");
    location.reload();
  });
  mobile.addEventListener("change", () => {
    if ($("#retry").hidden) render();
    else art.draw([], mobile.matches, false, true);
  });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && $("#retry").hidden)
      refresh().catch(() => note("花园刷新失败，请稍后重试"));
  });
  art.draw([], mobile.matches, false, true);
  try {
    const me = await api<{ csrf: string }>("/api/me");
    csrf = me.csrf;
    guest = false;
    await refresh();
  } catch {
    if (!guest || $("#auth").hidden) {
      $("#summary").textContent = "花园读取失败";
      $("#retry").hidden = false;
    }
    return;
  }
  setInterval(tick, 500);
  setInterval(() => {
    if (!document.hidden && Date.now() < pollUntil)
      refresh().catch(() => note("连接中断，正在重试…"));
  }, 3000);
}
