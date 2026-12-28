import { tools } from "./tools";
export const manifest = {
  slug: "files",
  serverInfo: { name: "files", version: "1.0.0" },
  instructions:
    "这里可以临时保存私人文件，并按需分享可撤销的下载短链。文件默认保留 72 小时，到期后自动清理。后续操作请使用保存时返回的 file_id。分步上传时，先向 upload_url 发送一次 PUT 请求上传原文件，再确认入库。短链最晚随文件一起到期，完整地址只在签发时返回。不要把地址写进日志，只有用户明确要求时才能对外分享。删除文件或撤销短链前，先确认用户意图。",
  tools,
};
