import { createServer } from "node:http";
import { createRpcHandler } from "../../shared/mcp";
import { manifest } from "./manifest";
import { client, type Api } from "./upstream/client";
import { Dependencies } from "./upstream/cache";
import { options } from "./tools";
async function handle(req: Request) {
  const deps = new Dependencies();
  const response = await createRpcHandler<Api>(manifest, options(deps))(
    req,
    client(deps),
  );
  const f = deps.freshness;
  if (f) {
    response.headers.set("X-MCP-Cache", f.cached ? "hit" : "miss");
    response.headers.set("X-MCP-Fetched-At", f.fetched_at);
    response.headers.set("X-MCP-Origin-TTL", String(f.ttl_sec));
  }
  return response;
}
export function rpc(data: unknown) {
  return handle(
    new Request("http://localhost/mcp", {
      method: "POST",
      body: JSON.stringify(data),
    }),
  );
}
export function server() {
  return createServer(async (req, res) => {
    if (!(
      (req.url === "/health" && req.method === "GET") ||
      (req.url === "/mcp" && req.method === "POST")
    ))
      return res.writeHead(404).end();
    try {
      let size = 0;
      const chunks: Buffer[] = [];
      for await (const c of req) {
        if ((size += c.length) > 65536) return res.writeHead(413).end();
        chunks.push(c);
      }

      const response = await handle(
        new Request("http://localhost" + req.url, {
          method: req.method,
          body: size ? Buffer.concat(chunks) : undefined,
        }),
      );
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(await response.text());
    } catch {
      res.writeHead(400).end();
    }
  });
}
