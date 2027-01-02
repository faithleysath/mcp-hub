import { el } from "./ui";
import { sheet, icon, box, action, type Service, type Api } from "./ticket";
function field(label: string, value = "", type = "text", placeholder = "") {
  const node = el("label", label),
    input = el("input");
  input.type = type;
  input.value = value;
  input.placeholder = placeholder;
  input.autocomplete = type === "password" ? "new-password" : "off";
  node.append(input);
  return { node, input };
}
export async function grant(api: Api, s: Service) {
  const data = await api<{ url?: string; manual?: boolean }>(
    "/" + s.slug + "/oauth/start",
    "POST",
  );
  if (data.url) location.assign(data.url);
  else editor(api, s, true);
}
export function saveDisabled(
  name: string,
  editing: boolean,
  changed: boolean,
  grant: boolean,
) {
  return !name.trim() || (editing && !changed && !grant);
}
export function editor(api: Api, s?: Service, manual = false) {
  let endpoint = s?.endpoint_url ?? "",
    kind = s?.auth_kind ?? "none",
    name = s?.name ?? "",
    summary = s?.summary ?? "";
  const title = s ? "编辑服务" : "接入外部服务";
  let resume: (() => void) | undefined;
  let dirty = () => false;
  function guarded(heading: string, step = "", changed = () => dirty()) {
    const view = sheet(heading, step),
      { d, page, foot } = view;
    d.oncancel = (event) => {
      if (!changed()) return;
      event.preventDefault();
      const restore = retain();
      const confirm = sheet("放弃未保存的更改？");
      d.oncancel = (e) => {
        e.preventDefault();
        restore();
      };
      const keep = action("继续编辑", restore);
      confirm.foot.append(
        keep,
        action("放弃更改", () => d.close(), "primary danger"),
      );
      keep.focus();
    };
    function retain() {
      const nodes = Array.from(d.childNodes),
        cancel = d.oncancel;
      return () => {
        d.replaceChildren(...nodes);
        d.oncancel = cancel;
        d.querySelector("h2")?.focus();
      };
    }
    return { page, foot, retain };
  }
  function first() {
    const { page, foot } = guarded(
      title,
      s ? "" : "1/2",
      () => dirty() || address.input.value.trim() !== endpoint,
    );
    const address = field(
      "服务地址",
      endpoint,
      "url",
      "https://mcp.example.com/mcp",
    );
    const hint = box("feedback", "粘贴 HTTPS 地址后自动探测。");
    const probe = action(
      "探测服务",
      async () => {
        const raw = address.input.value.trim();
        hint.textContent = "正在探测…";
        const data = await api<{
          auth_kind: string;
          name?: string;
          mode?: string;
        }>("/probe", "POST", { endpoint_url: raw });
        if (!page.isConnected || raw !== address.input.value.trim()) return;
        if (raw === endpoint && resume) return resume();
        resume = undefined;
        endpoint = raw;
        manual = data.mode === "manual";
        if (endpoint !== s?.endpoint_url) {
          kind = data.auth_kind;
          name = data.name ?? new URL(raw).hostname.split(".")[0]!;
        } else if (s) {
          kind = s.auth_kind;
          name = s.name;
          summary = s.summary;
        }
        second();
      },
      "primary",
    );
    address.input.oninput = () => {
      probe.disabled = !address.input.value.trim();
    };
    address.input.onpaste = () => setTimeout(() => probe.click(), 0);
    address.input.onkeydown = (e) => {
      if (e.key === "Enter") probe.click();
    };
    probe.disabled = !endpoint;
    page.append(address.node, hint);
    const example = action(s ? "返回" : "填入示例地址", () => {
      if (s && resume) return resume();
      address.input.value = "https://mcp.exa.ai/mcp";
      probe.disabled = false;
    });
    example.id = "example";
    foot.append(example, probe);
    address.input.focus();
  }
  function second() {
    const { page, foot, retain } = guarded(title, s ? "" : "2/2");
    resume = retain();
    const same = endpoint === s?.endpoint_url;
    const service = field("服务名称", name);
    service.input.maxLength = 64;
    const slug = field(
      "服务标识",
      s?.slug ??
        (name
          .toLowerCase()
          .replace(/[^a-z0-9-]+/g, "-")
          .replace(/^-+|-+$/g, "")
          .slice(0, 32) ||
          "service"),
    );
    slug.input.disabled = !!s;
    const desc = field("", summary, "text", "简要描述工具用途");
    desc.input.setAttribute("aria-label", "服务简介");
    const advanced = el("details", "", "advanced"),
      head = el("summary", "服务简介");
    head.append(icon("plus", 16));
    advanced.append(head, desc.node, slug.node);
    const auth = box("");
    auth.id = "auth-fields";
    const pills = box("pills"),
      methods = {
        none: "无认证",
        bearer: "Bearer",
        headers: "请求头",
        oauth2: "OAuth",
      };
    const rebind = action("重新授权", () => s && grant(api, s));
    rebind.id = "rebind";
    const addr = box("row spread endpoint", el("span", endpoint));
    if (s) addr.append(action("更换", first));
    page.append(
      addr,
      service.node,
      box(
        "choices-auth",
        box("row spread field-label", el("span", "认证方式"), rebind),
        pills,
      ),
      auth,
      advanced,
      box("feedback"),
    );
    const bearer = field(
      "访问令牌",
      "",
      "password",
      same && s.auth_kind === "bearer" ? "留空保留原令牌" : "输入令牌",
    );
    const client = field("Client ID"),
      secret = field("Client Secret", "", "password"),
      scope = field("Scope");
    const pairs = box("");
    function add(key = "", value = "", hidden = true) {
      const k = field("名称", key, "text", "X-API-Key"),
        v = field(
          "值",
          value,
          hidden ? "password" : "text",
          hidden && key ? "留空保留" : "输入值",
        );
      const check = field("机密", "", "checkbox");
      check.input.checked = hidden;
      check.input.onchange = () => {
        v.input.type = check.input.checked ? "password" : "text";
        v.input.value = "";
        v.input.placeholder = "输入值";
      };
      const row = box("header-pair", k.node, v.node, check.node);
      const remove = action(
        "",
        () => {
          row.remove();
          update();
        },
        "icon remove",
        "x",
        16,
      );
      remove.setAttribute("aria-label", "删除请求头");
      row.append(remove);
      pairs.append(row);
    }
    if (same) {
      for (const [k, v] of Object.entries(s.public_headers)) add(k, v, false);
      for (const k of s.secret_keys) add(k);
    }
    if (!pairs.childElementCount) add();
    const save = action(
      "",
      async () => {
        const data: Record<string, unknown> = {
          name: service.input.value,
          endpoint_url: endpoint,
          auth_kind: kind,
          summary: desc.input.value,
        };
        if (!s) data.slug = slug.input.value;
        if (kind === "bearer" && bearer.input.value)
          data.bearer = bearer.input.value;
        if (kind === "headers") {
          const pub: Record<string, string> = Object.create(null),
            priv: Record<string, string> = Object.create(null);
          const seen = new Set<string>();
          for (const line of pairs.children) {
            const [k, v, h] = line.querySelectorAll("input");
            if (!k?.value || !v || !h || seen.has(k.value.toLowerCase()))
              throw Error("请填写不重复的请求头名称。");
            seen.add(k.value.toLowerCase());
            (h.checked ? priv : pub)[k.value] = v.value;
          }
          if (
            !same ||
            s.auth_kind !== "headers" ||
            Object.keys(pub).length !== Object.keys(s.public_headers).length ||
            Object.entries(pub).some(([k, v]) => s.public_headers[k] !== v) ||
            Object.keys(priv).length !== s.secret_keys.length ||
            s.secret_keys.some((k) => priv[k] !== "")
          ) {
            data.public_headers = pub;
            data.secret_headers = priv;
          }
        }
        if (kind === "oauth2" && manual) {
          if (!client.input.value) throw Error("请填写 Client ID。");
          data.client_id = client.input.value;
          if (secret.input.value) data.client_secret = secret.input.value;
          if (scope.input.value) data.scope = scope.input.value;
        }
        const next = await api(
          s ? "/" + s.slug : "",
          s ? "PATCH" : "POST",
          data,
        );
        if (kind === "oauth2" && next.auth_status !== "ready")
          return grant(api, next);
        location.assign("/servers/" + next.slug);
      },
      "primary",
    );
    function values() {
      return JSON.stringify([
        service.input.value.trim(),
        desc.input.value.trim(),
        kind,
        ...Array.from(auth.querySelectorAll("input"), (input) =>
          input.type === "checkbox" ? input.checked : input.value,
        ),
      ]);
    }
    let initial = "";
    dirty = () => !same || values() !== initial;
    function update() {
      save.disabled = saveDisabled(
        service.input.value,
        !!s,
        dirty(),
        kind === "oauth2" && rebind.hidden && !manual,
      );
    }
    page.oninput = update;
    page.onchange = update;
    function draw() {
      pills.replaceChildren();
      for (const [key, label] of Object.entries(methods)) {
        const b = action(
          label,
          () => {
            kind = key;
            draw();
          },
          "",
        );
        b.setAttribute("aria-pressed", String(key === kind));
        pills.append(b);
      }
      const oauth =
        kind === "oauth2" &&
        (!same ||
          s.auth_status !== "ready" ||
          s.auth_kind !== "oauth2" ||
          manual);
      rebind.hidden = kind !== "oauth2" || oauth;
      auth.replaceChildren();
      if (kind === "bearer") auth.append(bearer.node);
      if (kind === "headers") {
        const more = action(
          "添加请求头",
          () => {
            add();
            update();
          },
          "plain",
          "plus",
          16,
        );
        more.id = "more-headers";
        auth.append(pairs, more);
      }
      if (oauth)
        auth.append(
          ...(manual
            ? [client.node, secret.node, scope.node]
            : [box("feedback", "确认后将前往授权，完成后自动审核。")]),
        );
      save.textContent = oauth ? "授权并接入" : s ? "保存更改" : "接入并审核";
      update();
    }
    draw();
    initial = values();
    update();
    foot.append(
      action(s ? "服务管理" : "上一步", () => {
        name = service.input.value;
        summary = desc.input.value;
        if (s) manage(s);
        else first();
      }),
      save,
    );
  }
  function manage(row: Service) {
    const { page, foot } = guarded("服务管理");
    const toggle = row.enabled ? "停用服务" : "启用服务";
    const confirm = (remove: boolean) => {
      const { page, foot } = guarded(remove ? "移除服务" : toggle);
      page.append(
        el(
          "p",
          row.name +
            "　" +
            (remove
              ? "将移除服务并撤销关联的单挂 OAuth 授权，操作无法撤回。"
              : row.enabled
                ? "停用后将无法调用工具。"
                : "启用后通过审核即可使用。"),
        ),
      );
      foot.append(
        action("取消", () => manage(row)),
        action(
          remove ? "确认移除" : toggle,
          async () => {
            await api(
              "/" + row.slug,
              remove ? "DELETE" : "PATCH",
              remove ? undefined : { enabled: !row.enabled },
            );
            location.assign(remove ? "/servers" : "/servers/" + row.slug);
          },
          "primary danger",
        ),
      );
    };
    page.append(
      box(
        "row spread",
        action(toggle, () => confirm(false)),
        action("移除服务", () => confirm(true), "plain negative"),
      ),
    );
    foot.append(action("返回编辑", () => resume?.()));
  }
  if (s) second();
  else first();
}
