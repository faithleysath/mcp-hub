import { tools } from "./tools";
export const manifest = {
  slug: "files",
  serverInfo: { name: "files", version: "2.0.0" },
  instructions:
    "私人临时储物柜，存放各服务产出、主动上传或从公开地址拉取的文件，未指定期限时保留 72 小时并到期自动清理。后续读写、更新或分享均使用 file_id。写入结果未确认时，先核对已有文件和短链，避免重复操作。较大文件先走 create_upload 获取上传请求信息，按返回的请求头完成直传后再确认入库。遗失编号可用 list_files 的 pending 状态找回有效预留。下载短链完整地址仅在签发时显示一次，请勿写入日志，仅在用户明确要求时对外分享。执行 delete_files 或 revoke_link 前须先向用户确认范围。",
  tools,
} as const;
