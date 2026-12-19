export const tiers = { global: { minute: 600, burst: 120 } };
export const feedback = {
  minute: 2,
  web: 5,
  mcp: 2,
  ai: 50,
  issues: 10,
  mcpIssues: 3,
  cooldown: 60,
};
export const protection: Record<string, string> = {
  "tomato-novel":
    "单实例串行，最多排队 8 个请求。含排队总时限 27 秒，上游响应不超过 4 MiB。",
  bilibili:
    "香港出口并发 3，发起间隔至少 350 ms，每分钟最多 100 次，排队上限 16。部分成功结果缓存 30–60 秒，触发风控后冷却 5 分钟。",
};
