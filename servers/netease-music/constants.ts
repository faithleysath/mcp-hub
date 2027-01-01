import { z } from "zod";
// 官方歌单标签白名单，来自 /api/playlist/catalogue。
export const playlistTags = [
  "华语",
  "欧美",
  "日语",
  "韩语",
  "粤语",
  "流行",
  "摇滚",
  "民谣",
  "电子",
  "舞曲",
  "说唱",
  "轻音乐",
  "爵士",
  "乡村",
  "R&B/Soul",
  "古典",
  "民族",
  "英伦",
  "金属",
  "朋克",
  "蓝调",
  "雷鬼",
  "世界音乐",
  "拉丁",
  "New Age",
  "古风",
  "后摇",
  "Bossa Nova",
  "清晨",
  "夜晚",
  "学习",
  "工作",
  "午休",
  "下午茶",
  "地铁",
  "驾车",
  "运动",
  "旅行",
  "散步",
  "酒吧",
  "怀旧",
  "清新",
  "浪漫",
  "伤感",
  "治愈",
  "放松",
  "孤独",
  "感动",
  "兴奋",
  "快乐",
  "安静",
  "思念",
  "综艺",
  "影视原声",
  "ACG",
  "儿童",
  "校园",
  "游戏",
  "70后",
  "80后",
  "90后",
  "00后",
  "网络歌曲",
  "KTV",
  "经典",
  "翻唱",
  "吉他",
  "钢琴",
  "器乐",
  "榜单",
] as const;
export const playlistTagSchema = z.enum(playlistTags);
export const channels = {
  weapi: "https://music.163.com",
  eapi: "https://interfacepc.music.163.com",
  android: "https://interface.music.163.com",
} as const;
const codes = new Map<number, string>([
  [301, "AUTH_EXPIRED"],
  [405, "RATE_LIMITED"],
  [-460, "RISK_REJECTED"],
  [-462, "VERIFICATION_REQUIRED"],
  [8821, "VERIFICATION_REQUIRED"],
  [250, "RISK_REJECTED"],
]);
export function refusalCodes() {
  return [...codes.keys()];
}
export function classify(http: number, code: number, reason?: string | number) {
  if (http === 429) return "RATE_LIMITED";
  if (http === 401) return "AUTH_EXPIRED";
  if (http >= 500) return "UPSTREAM_UNAVAILABLE";
  if (reason === "captcha") return "VERIFICATION_REQUIRED";
  return (
    codes.get(code) ??
    codes.get(Number(reason)) ??
    (http === 200 && code === 200 ? null : "UPSTREAM_REJECTED")
  );
}
