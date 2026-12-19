import { createServer } from "node:http";
import { invoke, schemas } from "./tools";
export async function rpc(data: any) {
  const { method, params, id } = data ?? {};
  const error = (code: number, message: string, status = 200) =>
    Response.json(
      { jsonrpc: "2.0", id: id ?? null, error: { code, message } },
      { status, headers: { "X-MCP-Outcome": "error" } },
    );
  if (data?.jsonrpc !== "2.0" || typeof method !== "string")
    return error(-32600, "Invalid request", 400);
  if (id === undefined) return new Response(null, { status: 202 });
  if (typeof id !== "string" && typeof id !== "number")
    return error(-32600, "Invalid id", 400);
  let result,
    outcome = "ok";
  switch (method) {
    case "initialize":
      result = {
        protocolVersion: "2025-11-25",
        capabilities: { tools: {} },
        serverInfo: { name: "bilibili-mcp", version: "1.0.0" },
      };
      break;
    case "ping":
      result = {};
      break;
    case "tools/list":
      result = { tools: schemas };
      break;
    case "tools/call": {
      result = await invoke(params?.name, params?.arguments ?? {});
      if ("isError" in result) {
        const msg = JSON.parse(result.content[0].text).error;
        if (msg.startsWith("429 "))
          return Response.json(
            { jsonrpc: "2.0", id, error: { code: -32000, message: "busy" } },
            { status: 429, headers: { "X-MCP-Outcome": "busy" } },
          );
        outcome = msg.startsWith("超时") ? "timeout" : "tool_error";
      }
      break;
    }
    default:
      return error(-32601, "Method not found");
  }
  return Response.json(
    { jsonrpc: "2.0", id, result },
    { headers: { "X-MCP-Outcome": outcome } },
  );
}
export function server() {
  return createServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/health" && req.method === "GET")
      return res.end('{"ok":true}');
    if (req.url !== "/mcp" || req.method !== "POST")
      return res.writeHead(404).end();
    try {
      let size = 0;
      const chunks: Buffer[] = [];
      for await (const c of req) {
        if ((size += c.length) > 65536) return res.writeHead(413).end();
        chunks.push(c);
      }
      const response = await rpc(JSON.parse(Buffer.concat(chunks).toString()));
      res.writeHead(response.status, {
        "X-MCP-Outcome": response.headers.get("X-MCP-Outcome") ?? "ok",
      });
      res.end(await response.text());
    } catch {
      res
        .writeHead(400)
        .end(
          '{"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"Parse error"}}',
        );
    }
  });
}
