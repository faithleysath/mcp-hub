import { services, type ServiceSlug } from "../../shared/services";
export type AccountReason = "connect" | "expired";
export function accountHint(service: ServiceSlug, reason?: AccountReason) {
  const entry = services.find((s) => s.slug === service);
  if (!entry || !("account" in entry) || !reason) return;
  const app = entry.account.appName;
  return (
    (reason === "expired"
      ? app + "会话已过期，请重新连接 "
      : "请连接" + app + "账号 ") +
    "https://mcp.isok.dev/servers/" +
    entry.slug
  );
}

const file =
  "已知 file_id 用 get_file 核对，未知时可在储物柜入口查已入库文件。";
const link = "按原 file_id 用 get_file 核对有效短链，完整地址不可重读。";
const checks: Record<string, string> = {
  "tomato-novel.post_community":
    "用 list_community 核对评论或回复，赞踩可能无法核实。",
  "tomato-novel.update_shelf": "用 list_shelf 核对相应视图。",
  "tomato-novel.put_progress": "用 get_progress 核对单书进度。",
  "tomato-novel.put_mark": "用 list_marks 核对同一来源的标注。",
  "tomato-novel.manage_library": "用 get_library_status 核对单书状态。",
  "netease-music.manage_cloud": '用 list_library(view="cloud") 核对。',
  "netease-music.manage_playlist":
    '用 list_library(view="playlists") 或 get_playlist 核对。',
  "netease-music.update_playlist_tracks":
    "先用 get_playlist(private=true) 核对待定变更，再查 get_account_status。",
  "netease-music.update_library":
    "用 list_library 核对收藏，头像在本人应用中查看。",
  "netease-music.post_feedback": "请在本人应用中核实反馈。",
  "files.fetch_file": file,
  "files.put_file": file + "完整短链不可重读。",
  "files.complete_upload": link,
  "files.update_file": "按原 file_id 用 get_file 核对文件内容与属性。",
  "files.delete_files": "用 get_file 逐项核对原文件编号。",
  "files.create_link": link,
  "files.revoke_link": "仅有 link_id 用 list_links 核对，" + link,
};
export function writeWarning(
  tool: string,
  confirmed = false,
  mounted?: ReadonlySet<string>,
) {
  const hint =
    tool === "files.create_upload"
      ? "先查本入口 inspect_calls，缺文件号时" +
        (mounted?.has("files.list_files") ? "" : "到 /mcp/files ") +
        '用 list_files(state="pending") 核对预留编号和期限。'
      : checks[tool];
  return (
    (confirmed ? "写入已成功，后续处理失败。" : "写入结果未确认。") +
    "不自动重发。" +
    (hint ?? "请先核对目标状态。")
  );
}
