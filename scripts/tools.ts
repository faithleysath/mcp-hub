import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createNovelSoundServer } from "../servers/tomato-novel/src/server";
import { schemas } from "../servers/bilibili/tools";
import { feedbackTool } from "../shared/feedback";
import type { Entry } from "../catalog";

export async function toolsFor(e: Entry) {
  let tools;
  if (e.slug === "tomato-novel") {
    const [a, b] = InMemoryTransport.createLinkedPair();
    const server = createNovelSoundServer(
      {} as Parameters<typeof createNovelSoundServer>[0],
    );
    const client = new Client({ name: "docs", version: "1" });
    await Promise.all([server.connect(a), client.connect(b)]);
    tools = (await client.listTools()).tools;
    await client.close();
  } else if (e.slug === "bilibili") tools = schemas;
  else if (e.kind === "inline") {
    const r = await e.handle(
      new Request("https://internal/mcp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", method: "tools/list", id: 1 }),
      }),
    );
    tools = (await r.json<any>()).result.tools;
  } else throw Error("Missing build-time tool definitions: " + e.slug);
  return [...tools, feedbackTool];
}
