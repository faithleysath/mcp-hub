export type AccountReason = "connect" | "expired";
export function accountHint(reason?: AccountReason) {
  const url = "https://mcp.isok.dev/servers/tomato-novel";
  if (reason === "connect") return "Connect tomato-novel account at " + url;
  if (reason === "expired")
    return "Tomato account session expired; reconnect the account at " + url;
}
export function writeWarning(tool: string, confirmed = false) {
  const check = tool.endsWith(".post_community")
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
