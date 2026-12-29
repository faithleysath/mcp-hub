import { $, el, copy, segment, wrap } from "./ui.js";
import { copyAddress } from "./address";
export const base = "https://mcp.isok.dev/mcp";
export function connect(root: HTMLElement, url: string) {
  const slug = root.dataset.slug!,
    address = $(".address", root),
    cmd = $(".command", root),
    code = $("code", cmd);
  wrap($("code", address), url);
  address.append(copy(el("button", "复制", "plain"), () => copyAddress(url)));
  cmd.append(copy(el("button", "复制命令", "primary"), () => code.textContent));
  const quoted = JSON.stringify(url);
  const commands = {
    Claude: "claude mcp add --transport http " + slug + " " + quoted,
    Cursor: JSON.stringify({ mcpServers: { [slug]: { url } } }),
    Codex: "codex mcp add " + slug + " --url " + quoted,
  };
  segment($(".clients", root), Object.keys(commands), "Claude", (v) => {
    $(".action-error", root)?.remove();
    if (v === "Claude" || v === "Cursor" || v === "Codex")
      wrap(code, commands[v]);
  });
  wrap(code, commands.Claude);
}
