import { makeFreshness, freshnessSchema } from "../../shared/contracts";
import { createExecutor, defineGatewayTool } from "../../shared/mcp";
import { mediaTools } from "../../shared/bili-media";
import { core, ids, lifetime } from "./contracts";
import { client, type Api } from "./upstream/client";
import { Dependencies } from "./upstream/cache";
import { fail } from "./upstream/failure";
import { discoveryTools } from "./tools/discovery";
import { creatorTools } from "./tools/creator";
import { pgcTools } from "./tools/pgc";
import { liveTools } from "./tools/live";
import { videoTools } from "./tools/video";
import { communityTools } from "./tools/community";
export { mediaTools };

export const tools = [
  defineGatewayTool({
    name: "resolve_link",
    title: "Resolve Bilibili IDs",
    description:
      "Extract resource IDs and video part from codes, official links or b23.tv shares.",
    input: core.resolve_link,
    output: ids.extend({ freshness: freshnessSchema }),
  }),
  ...Object.values(mediaTools),
  ...[
    ...discoveryTools,
    ...videoTools,
    ...communityTools,
    ...creatorTools,
    ...pgcTools,
    ...liveTools,
  ].map((tool) => ({
    ...tool,
    handler: async (a: any, get: Api) => ({
      ...((await tool.handler(a, get)) as object),
      freshness: makeFreshness(0),
    }),
  })),
];
export function options(deps: Dependencies) {
  return {
    fail,
    aroundRun: async (
      tool: { name: string },
      args: Record<string, any>,
      run: () => Promise<Record<string, any>>,
    ) => {
      const seconds = lifetime(tool.name, args);
      if (tool.name === "get_weekly_videos") deps.maxAge = seconds;
      return deps.finish(await run(), seconds);
    },
  };
}
export function invoke(name: string, args: unknown, fetcher?: Api) {
  const deps = new Dependencies();
  return createExecutor<Api>(tools, options(deps))(
    name,
    args,
    fetcher ?? client(deps),
  );
}
