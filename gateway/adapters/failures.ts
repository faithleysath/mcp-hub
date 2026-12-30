import { services, type ServiceSlug } from "../../shared/services";
export type AccountReason = "connect" | "expired";
export function accountHint(service: ServiceSlug, reason?: AccountReason) {
  const entry = services.find((s) => s.slug === service);
  if (!entry || !("account" in entry)) return;
  const url = "https://mcp.isok.dev/servers/" + entry.slug;
  if (service === "netease-music" && reason)
    return (
      (reason === "expired"
        ? "网易云音乐会话已过期，请重新连接 "
        : "请连接网易云音乐账号 ") + url
    );
  if (reason === "connect") return "Connect tomato-novel account at " + url;
  if (reason === "expired")
    return "Tomato account session expired; reconnect the account at " + url;
}
export function writeWarning(tool: string, confirmed = false) {
  const check =
    tool === "netease-music.manage_cloud"
      ? 'Check list_library(view="cloud") first.'
      : tool === "netease-music.post_feedback"
        ? "Feedback may already have taken effect."
        : tool === "netease-music.update_playlist_tracks"
          ? "Check get_playlist and get_account_status first."
          : tool.endsWith(".post_community")
            ? "Check list_community first."
            : tool.startsWith("files.")
              ? "Check list_files or get_file first."
              : "Verify state with a read tool first.";
  return (
    (confirmed ? "Write succeeded. " : "Write outcome unconfirmed. ") +
    "Do not replay automatically. " +
    check
  );
}
