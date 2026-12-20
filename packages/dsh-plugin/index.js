import { attachOrStart } from "@mcp-hub/node-core";

export const name = "@mcp-hub/dsh-plugin";
export const inject = [];
export function apply(ctx) {
  const pending = attachOrStart();
  ctx.on("dispose", async () => (await pending).detach());
  return pending.then(() => {});
}
