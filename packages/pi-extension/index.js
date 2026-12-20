import { attachOrStart } from "@mcp-hub/node-core";

export default function extension(pi) {
  let pending;
  function connect() {
    if (!pending) {
      const current = attachOrStart();
      pending = current;
      const clear = () => {
        if (pending === current) pending = undefined;
      };
      current.then((core) => core.closed.then(clear), clear);
    }
    return pending;
  }
  pi.on("session_start", async () => {
    await connect();
  });
  pi.on("session_shutdown", async () => {
    const current = pending;
    pending = undefined;
    await (await current)?.detach();
  });
  pi.registerCommand("mcp-hub", {
    description: "查看本机 MCP Hub 状态",
    async handler(_args, ctx) {
      const core = await connect();
      ctx.ui.notify(await core.status(), "info");
    },
  });
}
