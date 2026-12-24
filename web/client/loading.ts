export function delay(show: (slow: boolean) => void) {
  const start = setTimeout(() => show(false), 160);
  const slow = setTimeout(() => show(true), 4000);
  return () => {
    clearTimeout(start);
    clearTimeout(slow);
  };
}

export function indicator(label: string, mini = false, cable = false) {
  const mark = document.createElement("span");
  mark.className = "loader" + (mini ? " mini" : "");
  if (cable) {
    mark.classList.add("cable");
    const ns = "http://www.w3.org/2000/svg";
    const line = document.createElementNS(ns, "svg");
    line.setAttribute("viewBox", "0 0 64 24");
    line.setAttribute("aria-hidden", "true");
    for (const cls of ["track", "wire"]) {
      const path = document.createElementNS(ns, "path");
      path.setAttribute(
        "d",
        mini
          ? "M4 12H14 M27 12H37 M50 12H60"
          : "M3 16C13 16 37 21 36 9S11 15 31 15H60",
      );
      path.setAttribute("pathLength", "100");
      path.setAttribute("class", cls);
      line.append(path);
    }
    mark.append(line);
  } else {
    const cat = document.querySelector<HTMLTemplateElement>("#peek");
    if (cat && mini) {
      const eyes = document.createElement("span");
      eyes.className = "eyes";
      eyes.append(document.createElement("i"), document.createElement("i"));
      mark.append(eyes);
    } else
      mark.append(
        (
          cat ?? document.querySelector<HTMLTemplateElement>("#bloom")!
        ).content.cloneNode(true),
      );
  }
  mark.append(label);
  return mark;
}

// The original label stays in flow; the busy face never participates in sizing.
export function busyButton(
  node: HTMLElement,
  label: string,
  status?: HTMLElement,
) {
  node.setAttribute("aria-busy", "true");
  let note = status;
  const stop = delay((slow) => {
    if (!node.isConnected) return;
    note ??= document.createElement("span");
    note.setAttribute("role", "status");
    if (!slow) {
      const face = indicator(
        node.offsetWidth >= 96 ? label.slice(0, 2) + "中" : "",
        true,
        !!status,
      );
      face.classList.add("face");
      node.append(face);
      if (!status) {
        note.className = "action-note";
        const row = node.closest("#account .row");
        (row ?? node).append(note);
      }
    }
    const message = (slow ? "仍在" : "正在") + label + "…";
    note.replaceChildren(status ? indicator(message, false, true) : message);
  });
  return () => {
    stop();
    node.removeAttribute("aria-busy");
    node.querySelector(".face")?.remove();
    if (status) status.replaceChildren();
    else note?.remove();
  };
}

const pending = new WeakMap<HTMLElement, () => void>();
export function cancelRead(root: HTMLElement) {
  pending.get(root)?.();
}
export async function readRegion<T>(
  root: HTMLElement,
  label: string,
  request: () => Promise<T>,
  paint: (value: T, shown: boolean) => void,
  options: {
    slot?: HTMLElement;
    skeleton?: boolean;
    failed?: () => void;
    confirmed?: boolean;
    mini?: boolean;
    progress?: (slow: boolean) => void;
  } = {},
) {
  cancelRead(root);
  if (options.confirmed)
    for (const item of root.children) (item as HTMLElement).inert = true;
  const note = options.slot ?? document.createElement("div");
  if (!options.slot) {
    root.querySelector(":scope > .read-error")?.remove();
    root.prepend(note);
  }
  note.setAttribute("role", "status");
  if (note !== root || note.querySelector("button")) note.replaceChildren();
  root.classList.remove("arrive");
  root.setAttribute("aria-busy", "true");
  let shown = false;
  const stop = delay((slow) => {
    if (!root.isConnected) return;
    shown = true;
    root.classList.add("waiting");
    if (options.progress) options.progress(slow);
    else
      note.replaceChildren(
        indicator((slow ? "仍在" : "") + label + "…", options.mini),
      );
    if (options.skeleton) {
      const bones = document.createElement("div");
      bones.className = "bones";
      note.append(bones);
    }
  });
  function finish(keep = false) {
    stop();
    pending.delete(root);
    root.removeAttribute("aria-busy");
    root.classList.remove("waiting");
    if (!options.slot) note.remove();
    else if (!keep) note.replaceChildren();
  }
  pending.set(root, finish);
  try {
    const data = await request();
    if (pending.get(root) !== finish) return;
    if (!root.isConnected) return finish();
    if (options.slot === root) note.replaceChildren();
    paint(data, shown);
    if (shown) root.classList.add("arrive");
    finish(options.slot === root);
  } catch (error) {
    if (pending.get(root) !== finish) return;
    finish();
    if (!root.isConnected) return;
    options.failed?.();
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "plain";
    retry.textContent = options.confirmed ? "重新读取" : "重试";
    retry.onclick = () => {
      if (!options.slot) note.remove();
      void readRegion(root, label, request, paint, options);
    };
    note.replaceChildren(
      (options.confirmed ? "操作已完成，" : "") + label + "失败。",
      retry,
    );
    if (error instanceof Error && root.closest(".admin"))
      note.prepend(error.message + "。");
    if (!options.slot) {
      note.className = "read-error";
      root.prepend(note);
    }
  }
}
