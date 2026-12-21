import { readFileSync } from "node:fs";
const config = JSON.parse(readFileSync("gateway/wrangler.jsonc", "utf8"));
export const compatibility = {
  compatibilityDate: config.compatibility_date,
  compatibilityFlags: config.compatibility_flags,
};
