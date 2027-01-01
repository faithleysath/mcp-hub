import { tools } from "./tools";
export const manifest = {
  slug: "bilibili",
  serverInfo: { name: "bilibili", version: "1.0.0" },
  instructions:
    "哔哩哔哩目前是占位服务，业务仅提供 echo 工具测试连通性。视频查询等功能将在服务重写后接入。",
  tools,
} as const;
