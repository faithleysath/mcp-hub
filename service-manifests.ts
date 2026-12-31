import { manifest as tomato } from "./servers/tomato-novel/manifest";
import { manifest as bilibili } from "./servers/bilibili/manifest";
import { manifest as music } from "./servers/netease-music/manifest";
import { manifest as files } from "./servers/files/manifest";
import { manifest as ai } from "./servers/ai/manifest";

export function registerServices() {
  return {
    "tomato-novel": tomato,
    bilibili,
    files,
    ai,
    "netease-music": music,
  };
}
