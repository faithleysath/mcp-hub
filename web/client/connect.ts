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
    client = "✳ Claude";
  const address = $(".address", root),
    cmd = $(".command", root),
    slug = root.dataset.slug!;
  const copyUrl = copy(el("button", "复制", "plain"), () => copyAddress(url)),
    copyCmd = copy(
      el("button", "复制", "plain"),
      () => $("code", cmd).textContent,
    );
  address.append(copyUrl);
  cmd.append(copyCmd);
  function render() {
    $("code", address).textContent = url;
    const header = key ? ' -H "Authorization: Bearer $MCP_HUB_API_KEY"' : "";
    const quoted = JSON.stringify(url);
    const commands: Record<string, string> = {
      "✳ Claude":
        "claude mcp add --transport http" +
        (key ? ' --header "Authorization: Bearer $MCP_HUB_API_KEY"' : "") +
        " " +
        slug +
        " " +
        quoted,
      "◩ Cursor": JSON.stringify({
        mcpServers: {
          [slug]: {
            url,
            ...(key
              ? { headers: { Authorization: "Bearer ${env:MCP_HUB_API_KEY}" } }
              : {}),
          },
        },
      }),
      "⌘ Codex":
        "codex mcp add " +
        slug +
        " --url " +
        quoted +
        (key ? " --bearer-token-env-var MCP_HUB_API_KEY" : ""),
      "› curl":
        "curl " +
        quoted +
        header +
        ` -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'`,
    };
    $("code", cmd).textContent = commands[client];
  }
  if (privateEndpoint) $(".auth", root).textContent = "仅本人 Key";
  else
    segment($(".auth", root), ["匿名", "带 Key"], "匿名", (v) => {
      key = v === "带 Key";
      render();
    });
  segment(
    $(".clients", root),
    ["✳ Claude", "◩ Cursor", "⌘ Codex", "› curl"],
    client,
    (v) => {
      client = v;
      render();
    },
  );
  render();
}
