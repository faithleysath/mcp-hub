import { tools } from "./tools";
export const manifest = {
  slug: "netease-music",
  serverInfo: { name: "netease-music", version: "1.0.0" },
  instructions:
    "网易云音乐目前是占位服务，仅提供 echo 工具测试连通性。音乐查询等功能将在服务重写后接入。",
  tools,
} as const;
