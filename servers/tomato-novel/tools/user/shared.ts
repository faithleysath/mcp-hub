import type { TomatoToolContext } from "../../ports";
import { localMeta } from "../shared";

export function withActiveBinding(
  ctx: TomatoToolContext,
  write: () => Promise<void>,
) {
  if (ctx.withActiveBinding) return ctx.withActiveBinding(write);
  if (ctx.account) throw new Error("Missing account write guard");
  return write();
}

export function writeMeta(ctx: TomatoToolContext) {
  return localMeta(ctx, {
    windowSec: 0,
    source: "upstream",
    lane: "user",
    cached: false,
  });
}
