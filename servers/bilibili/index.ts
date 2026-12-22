import { createServer } from "node:http";
import { createRpcHandler } from "../../shared/mcp";
import { manifest } from "./manifest";
import { api } from "./upstream";

import { fail } from "./tools";
const handle = createRpcHandler<typeof api>(manifest, { fail });
export function rpc(data: unknown) {
  return handle(
    new Request("http://localhost/mcp", {
      method: "POST",
      body: JSON.stringify(data),
    }),
    api,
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
        api,
      );
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(await response.text());
    } catch {
      res.writeHead(400).end();
    }
  });
}
