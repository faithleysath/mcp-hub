import { $, el, button, copy, segment, wrap } from "./ui.js";
import { copyAddress } from "./address";
export { copyAddress };
export const base = "https://mcp.isok.dev/mcp";
export function connect(
  root: HTMLElement,
  endpoint: string,
  privateEndpoint = false,
) {
  const modes = privateEndpoint
    ? ["OAuth", "带 Key"]
    : ["匿名", "OAuth", "带 Key"];
  let auth = modes[0],
    client = "Claude",
    url = endpoint;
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
  const link = $("a", root);
  address.append(copy(el("button", "复制", "plain"), () => copyAddress(url)));
  cmd.append(
    expand,
    copy(el("button", "复制命令", "primary"), () => code.textContent),
  );
  function render() {
    const key = auth === "带 Key";
    const oauth = auth === "OAuth";
    curl.hidden = oauth;
    if (oauth && client === "curl") return claude.click();
    url =
      oauth && !privateEndpoint
        ? endpoint.replace(base, base + "/oauth")
        : endpoint;
    wrap($("code", address), url);
    link.hidden = !key && (!oauth || privateEndpoint);
    link.textContent = key
      ? "管理 API Key ↗"
      : "手填客户端？去我的空间管理客户端 ↗";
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
  segment($(".auth", root), modes, auth, (v) => {
    auth = v;
    render();
  });
  const [claude, , , curl] = segment(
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
