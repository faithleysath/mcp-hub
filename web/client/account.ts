import { enterGarden, sizeGarden } from "./entrance";
import { busyButton } from "./loading";
import { flowerKind, draw, type Flower } from "./drawing";
import { $, problem, showDialog } from "./ui";
type Grant = {
  id: string;
  name: string;
  created_at: number;
  last_used_at: number | null;
};
export async function account() {
  const garden = document.querySelector<SVGSVGElement>("#garden")!,
    card = $<HTMLDialogElement>("#card"),
    mobile = matchMedia("(width <= 760px)"),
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
  let noticeTimer: number, petTimer: number, timer: number | undefined;
  const pageSize = 6;
  let finishEntry: (() => void) | undefined;
  $(".cat").setAttribute("tabindex", "0");
  sizeGarden(garden, mobile.matches);
  function note(message: string) {
    if (card.open) return;
    clearTimeout(noticeTimer);
    $("#notice").textContent = message;
    $("#notice").hidden = false;
    noticeTimer = setTimeout(() => ($("#notice").hidden = true), 3000);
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
    if (garden.hasAttribute("aria-busy")) finishEntry?.();
    finishEntry = undefined;
    const arrival = $("#auth").hidden;
    const count = clients.length;
    $("#auth").hidden = false;
    $("#auth").textContent = guest ? "登录" : "退出";
    $("#avatar").toggleAttribute("hidden", guest);
    $("#signIn").hidden = !guest;
    $("#seed").hidden = guest || !!deadline;
    $("#pair").hidden = !deadline;
    $("#seed span").textContent = count ? "种一朵新花" : "种下第一朵花";
    $("#summary").textContent = "";
    $("#paired-count").hidden = count < pageSize;
    $("#paired-count").textContent = `已有 ${count} 个客户端`;
    const total = Math.max(
      1,
      Math.ceil((count + Number(!!deadline)) / pageSize),
    );
    page = Math.min(page, total - 1);
    $("#pages").hidden = total < 2 || !!deadline;
    $("#pages span").textContent = `${page + 1} / ${total}`;
    $<HTMLButtonElement>("#prev").disabled = !page;
    $<HTMLButtonElement>("#next").disabled = page === total - 1;
    draw(
      garden.querySelector<SVGGElement>("#scene")!,
      mobile.matches,
      clients.slice(page * pageSize, (page + 1) * pageSize),
      !!deadline,
      guest,
      born,
    );
    if (arrival)
      finishEntry = enterGarden(garden, mobile.matches, guest, still);
    else {
      $("#lock").setAttribute("opacity", guest ? "1" : "0");
      $(".bell").setAttribute("opacity", guest ? "0" : "1");
    }
    if (card.open && chosen) {
      garden
        .querySelector('[data-client="' + CSS.escape(chosen.id) + '"] .flower')
        ?.classList.add("selected");
      position();
    }
  }
  function pet() {
    clearTimeout(petTimer);
    const cat = $(".cat");
    cat.classList.add("happy");
    petTimer = setTimeout(() => cat.classList.remove("happy"), 1000);
  }
  document.addEventListener("pointermove", (e) => {
    if (still.matches || card.open || e.pointerType !== "mouse" || !$(".head"))
      return;
    const b = $(".head").getBoundingClientRect(),
      x = e.clientX - b.left - b.width / 2,
      y = e.clientY - b.top - b.height / 2;
    const f = Math.max(85, Math.hypot(x, y));
    garden
      .querySelectorAll(".pupil")
      .forEach((o) =>
        o.setAttribute("transform", `translate(${(x * 7) / f} ${(y * 4) / f})`),
      );
  });
  function position() {
    if (!card.open) return;
    const title = $("#detailTitle");
    if (mobile.matches) {
      card.removeAttribute("data-long");
      const line = parseFloat(getComputedStyle(title).lineHeight);
      card.toggleAttribute("data-long", title.offsetHeight > Math.ceil(line));
      const main = $("#space");
      main.dataset.room = String(
        Math.floor(
          innerHeight - card.offsetHeight - main.getBoundingClientRect().top,
        ),
      );
      return;
    }
    card.toggleAttribute("data-long", title.textContent.length > 24);
    const target = $(".selected .hit");
    if (!target) return;
    const flower = target.getBoundingClientRect();
    const head = $(".head").getBoundingClientRect();
    const cx = flower.left + flower.width / 2;
    const cy = flower.top + flower.height / 2;
    const west = cx < innerWidth / 2;
    const width = card.offsetWidth;
    const height = card.offsetHeight;
    const gutter = 16;
    const gap = 20;
    const edge = west ? flower.left - gap - width : flower.right + gap;
    const outside = edge >= gutter && edge + width <= innerWidth - gutter;
    const below = flower.bottom + gap + height <= innerHeight - gutter;
    // Keep the inner flowers on the outside edge; the outer blooms point down to their cards.
    const side =
      outside &&
      (!below || (west ? cx > head.left - 70 : cx < head.right + 70));
    const aligned = west
      ? Math.min(cx - width / 2, head.left - gap - width)
      : Math.max(cx - width / 2, head.right + gap);
    const clamp = (value: number, max: number) =>
      Math.round(Math.max(gutter, Math.min(value, max - gutter)));
    const x = clamp(side ? edge : aligned, innerWidth - width);
    const controls = [$("#pages"), $("#pair")].find((node) => {
      if (node.hidden) return false;
      const box = node.getBoundingClientRect();
      return x < box.right + gap && x + width > box.left - gap;
    });
    const bottom = controls
      ? controls.getBoundingClientRect().top - 8
      : innerHeight;
    const above =
      !side &&
      flower.bottom + gap + height > bottom - gutter &&
      cy > height + gutter;
    const anchor = above ? flower.top - gap - height : flower.bottom + gap;
    const y = clamp(side ? cy - 37 : anchor, bottom - height);
    card.dataset.placement = side
      ? west
        ? "left"
        : "right"
      : above
        ? "above"
        : "below";
    card.dataset.x = String(x);
    card.dataset.y = String(y);
    card.dataset.tip = String(Math.round(side ? cy - y : cx - x));
  }
  window.addEventListener("resize", position);
  garden.addEventListener("keydown", (e) => {
    if ((e.key === "Enter" || e.key === " ") && !e.repeat) {
      e.preventDefault();
      e.target!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    }
  });
  garden.addEventListener("click", (e) => {
    const flower = (e.target as Element).closest<SVGGElement>(".flower");
    if (!flower) {
      if ((e.target as Element).closest(".cat")) pet();
      return;
    }
    const data = clients.find(
      (c) => c.id === flower.parentElement!.dataset.client,
    );
    if (busy || !data || card.open || garden.hasAttribute("aria-busy")) return;
    clearTimeout(noticeTimer);
    $("#notice").hidden = true;
    chosen = data;
    flower.classList.add("selected");
    $("#info").hidden = false;
    $("#confirm").hidden = true;
    const sample = flower.querySelector("use")!.cloneNode() as SVGUseElement;
    sample.removeAttribute("transform");
    $("#sample").replaceChildren(sample);
    $("#status").classList.toggle("quiet", data.quiet);
    $("#detailTitle").textContent = data.name;
    $("#first").textContent = date(data.first);
    $("#recent").textContent = data.last ? ago(data.last) : "暂无调用";
    $("#recent").title = data.last ? date(data.last) : "";
    $("#status").textContent = data.quiet
      ? "已授权 · 休眠中"
      : "已授权 · 活跃中";
    showDialog(card, flower);
    position();
  });
  $("#close").addEventListener("click", () => card.close());
  card.addEventListener("close", () => {
    if (!card.open) $(".selected")?.classList.remove("selected");
  });
  let touchY: number | null = null;
  card.addEventListener(
    "touchstart",
    (e) => {
      const touch = e.touches.item(0);
      touchY =
        touch && touch.clientY - card.getBoundingClientRect().top < 50
          ? touch.clientY
          : null;
    },
    { passive: true },
  );
  card.addEventListener("touchend", (e) => {
    const touch = e.changedTouches.item(0);
    if (touch && touchY !== null && touch.clientY - touchY > 65) card.close();
  });
  $("#cut").addEventListener("click", () => {
    $("#info").hidden = true;
    $("#confirm").hidden = false;
    position();
    $("#cancel").focus();
  });
  $("#cancel").addEventListener("click", () => {
    $("#info").hidden = false;
    $("#confirm").hidden = true;
    position();
    $("#cut").focus();
  });

  async function api<T>(
    path: string,
    method = "GET",
    body?: object,
  ): Promise<T> {
    const round = revision;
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
      if (round !== revision) throw Error("请重新登录");
      clearInterval(timer);
      $("#retry").hidden = true;
      if (!guest) note("登录已失效，请重新登录");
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
        ({ id, name, created_at: first, last_used_at: last }) => ({
          id,
          name,
          first,
          last,
          kind: flowerKind(name, id),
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
        pet();
        pollUntil = deadline;
        note("新客户端已授权");
      }
    } finally {
      // Promise.all can reject while the other request is still in flight.
      if (version === revision) revision++;
      refreshing = false;
    }
  }
  function action(id: string, fn: () => Promise<void>) {
    const button = $<HTMLButtonElement>(id);
    button.addEventListener("click", async () => {
      if (busy) return;
      $("#problem")?.remove();
      $("#notice").hidden = true;
      busy = button.disabled = true;
      const finish = busyButton(button, button.textContent.trim());
      revision++;
      try {
        await fn();
      } catch {
        card.close();
        if (!guest) problem(Error("操作未确认，请刷新查看"));
      } finally {
        finish();
        busy = button.disabled = false;
      }
    });
  }
  action("#revoke", async () => {
    const data = chosen;
    if (!data) return;
    await api("/api/me/grants/" + encodeURIComponent(data.id), "DELETE");
    card.close();
    const [stem, crown] = garden.querySelectorAll(
      '[data-client="' + CSS.escape(data.id) + '"]',
    );
    stem?.classList.add("fall");
    const flower = crown?.querySelector(".flower");
    flower?.classList.add("fade");
    flower?.setAttribute("tabindex", "-1");
    if (!still.matches)
      await Promise.allSettled(
        garden.getAnimations({ subtree: true }).map((a) => a.finished),
      );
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
    if (busy) return;
    page--;
    render();
  });
  $("#next").addEventListener("click", () => {
    if (busy) return;
    page++;
    render();
  });

  $("#retry").addEventListener("click", load);
  const login = () => location.assign("/auth/github");
  $("#signIn").addEventListener("click", login);
  action("#auth", async () => {
    if (guest) return login();
    await api("/auth/logout", "POST");
    location.reload();
  });
  mobile.addEventListener("change", () => {
    sizeGarden(garden, mobile.matches);
    if (!$("#auth").hidden) render();
  });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && !$("#auth").hidden)
      refresh().catch(() => !guest && note("花园刷新失败，请稍后重试"));
  });
  void Promise.allSettled([
    document.fonts.load("730 18px Bricolage"),
    document.fonts.load('16px "IBM Plex Mono"'),
  ]);
  return load();
  async function load() {
    $("#retry").hidden = true;
    $("#summary").textContent = "";
    garden.setAttribute("aria-busy", "true");
    try {
      const me = await api<{ csrf: string }>("/api/me");
      csrf = me.csrf;
      guest = false;
      await refresh();
    } catch {
      if (!guest || $("#auth").hidden) {
        garden.removeAttribute("aria-busy");
        $("#summary").textContent = "花园读取失败，请检查网络后重试";
        $("#retry").hidden = false;
      }
      return;
    }
    let ticks = 0;
    timer = setInterval(() => {
      tick();
      if (++ticks % 6 === 0 && !document.hidden && Date.now() < pollUntil)
        refresh().catch(() => !guest && note("连接中断，正在重试…"));
    }, 500);
  }
}
