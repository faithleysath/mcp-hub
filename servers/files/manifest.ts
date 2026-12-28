import { tools } from "./tools";
export const manifest = {
  slug: "files",
  serverInfo: { name: "files", version: "1.0.0" },
  instructions:
    "文件私有，凭 file_id 跨工具使用，未指定保留期时存放 72 小时，到期自动清理。分步上传时向 upload_url 单次 PUT 原文件，再确认入库。短链最晚随文件到期，完整地址仅在签发时返回，勿写入日志，仅按用户明确要求外发。",
  tools,
};
