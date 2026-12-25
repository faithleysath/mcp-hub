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
    mark.append(
      document
        .querySelector<HTMLTemplateElement>("#bloom")!
        .content.cloneNode(true),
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
        const row = node.closest(".addr, .command, .row");
        (row ?? node).append(note);
      }
    }
    if (slow) note.classList.add("slow");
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
