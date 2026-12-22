import { $, el, button, copy, segment } from "./ui.js";
import { copyAddress } from "./address";
export { copyAddress };
export const base = "https://mcp.isok.dev/mcp";
export function connect(
  root: HTMLElement,
  url: string,
  privateEndpoint = false,
) {
  let key = privateEndpoint,
    client = "Claude";
  const address = $(".address", root),
    cmd = $(".command", root),
    slug = root.dataset.slug!;
  const code = $("code", cmd);
  const expand = button(
    "展开完整命令",
    () => {
      const collapsed = code.classList.toggle("collapsed");
      expand.textContent = collapsed ? "展开完整命令" : "收起命令";
      expand.setAttribute("aria-expanded", String(!collapsed));
    },
    "plain",
  );
  function wrap(target: HTMLElement, text: string) {
    target.replaceChildren();
    text.split(/(?<=\/)(?!\/)/).forEach((part, i) => {
      if (i) target.append(el("wbr"));
      target.append(part);
    });
  }
  wrap($("code", address), url);
  address.append(copy(el("button", "复制", "plain"), () => copyAddress(url)));
  cmd.append(
    expand,
    copy(el("button", "复制命令", "primary"), () => code.textContent),
  );
  function render() {
    $("a", root).hidden = !key;
    const header = key ? ' -H "Authorization: Bearer $MCP_HUB_API_KEY"' : "";
    const quoted = JSON.stringify(url);
    const commands: Record<string, string> = {
      Claude:
        "claude mcp add --transport http" +
        (key ? ' --header "Authorization: Bearer $MCP_HUB_API_KEY"' : "") +
        " " +
        slug +
        " " +
        quoted,
      Cursor: JSON.stringify({
        mcpServers: {
          [slug]: {
            url,
            ...(key
              ? { headers: { Authorization: "Bearer ${env:MCP_HUB_API_KEY}" } }
              : {}),
          },
        },
      }),
      Codex:
        "codex mcp add " +
        slug +
        " --url " +
        quoted +
        (key ? " --bearer-token-env-var MCP_HUB_API_KEY" : ""),
      curl:
        "curl " +
        quoted +
        header +
        ` -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'`,
    };
    wrap(code, commands[client]);
    code.classList.toggle("collapsed", client === "curl");
    expand.hidden = client !== "curl";
    expand.textContent = "展开完整命令";
    expand.setAttribute("aria-expanded", "false");
  }
  if (privateEndpoint) $(".auth", root).textContent = "仅本人 Key";
  else
    segment($(".auth", root), ["匿名", "带 Key"], "匿名", (v) => {
      key = v === "带 Key";
      render();
    });
  segment(
    $(".clients", root),
    ["Claude", "Cursor", "Codex", "curl"],
    client,
    (v) => {
      client = v;
      render();
    },
  );
  render();
}
