import { tools } from "./tools";
export const manifest = {
  slug: "files",
  serverInfo: { name: "files", version: "1.0.0" },
  instructions:
    "私人临时储物柜，文件到期自动清理；只在用户明确要求时外发下载链接，完整链接地址不要写进日志或无关输出。小文本、base64 二进制或本次 run_code 的图片句柄用 put_file 一步存入拿到 file_id；体量超直存限额时先 create_upload 拿短时有效的 upload_url，按原字节数与 MIME 类型单次 PUT 直传后再调 complete_upload 校验入库。查找与读取用 list_files 和 get_file：text 模式分段预览文本并续传 next_offset，image 模式预览小图；get_file 只列有效短链摘要、不重复返回完整地址。外发下载用 create_link 或存入时的 create_link 参数，链接完整地址只在签发响应里出现一次，之后凭 link_id 管理。延寿用 extend_file（从当前重算到期，不顺延已发短链），撤销单条或全部短链用 revoke_link，彻底删除文件并使短链全部失效用 delete_file。跨工具交付时串联 file_id，删除与撤销前先确认用户意图。",
  tools,
};
