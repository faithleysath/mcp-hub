import { tools } from "./tools";
export const manifest = {
  slug: "ai",
  serverInfo: { name: "ai", version: "1.0.0" },
  instructions:
    "模型与算法目前是占位服务，业务仅提供 echo 工具测试连通性。模型调用等功能将在服务重写后接入。",
  tools,
} as const;
