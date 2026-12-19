import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createNovelSoundServer } from "../servers/tomato-novel/src/server";
import { schemas } from "../servers/bilibili/tools";
import { digestTool, digestsTool } from "../shared/digest";
import { feedbackTool } from "../shared/feedback";
import { catalog, type Entry } from "../catalog";
import { mkdir, writeFile } from "node:fs/promises";

export async function toolsFor(e: Entry) {
  let tools;
  if (e.slug === "tomato-novel") {
    const [a, b] = InMemoryTransport.createLinkedPair();
    const server = createNovelSoundServer(
      {} as Parameters<typeof createNovelSoundServer>[0],
    );
    const client = new Client({ name: "docs", version: "1" });
    await Promise.all([server.connect(a), client.connect(b)]);
    tools = [...(await client.listTools()).tools, digestTool, digestsTool];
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

if (import.meta.main) {
  const index = (
    await Promise.all(
      catalog.map(async (e) =>
        (await toolsFor(e))
          .filter((t) => t.name !== feedbackTool.name)
          .map((t) => ({
            service: e.slug,
            name: t.name,
            title:
              e.tools.find((x) => x.name === t.name)?.title ?? t.title ?? "",
            description: t.description,
            inputSchema: t.inputSchema,
          })),
      ),
    )
  ).flat();
  await mkdir("build", { recursive: true });
  await writeFile("build/discovery.json", JSON.stringify(index));
}
