import { limiterFixture } from "./limit-fixture";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import worker from "../../servers/tomato-novel/src";
import { wasmCall } from "../../servers/tomato-novel/src/wasm-core";
import { vi, expect } from "vitest";
import gateway, { type Env } from "../../gateway/router";
import { catalog, endpoint } from "../../catalog";
const ok = async () => ({ success: true });
const env = {
  EDGE_IP_GUARD: { limit: ok },
  LIMITER: { ...limiterFixture },
  TOMATO_NOVEL: {
    fetch: async () =>
      Response.json(
        { result: { isError: true } },
        { headers: { "X-MCP-Outcome": "tool_error" } },
      ),
  },
  EVENTS: { writeDataPoint: vi.fn() },
  IP_SALT: "test-only",
} as unknown as Env;
const waits: Promise<unknown>[] = [];
const ctx = {
  waitUntil: (p: Promise<unknown>) => waits.push(p),
} as unknown as ExecutionContext;
const url = endpoint(catalog[0]);
const backend = (r: Request) =>
  worker.fetch(r, { TOMATO_NOVEL_CONFIG: {} as KVNamespace });
const mock = vi.mocked(wasmCall);
function reply(json: unknown, status = 200) {
  mock.mockResolvedValueOnce({ status, json });
}
async function connect() {
  const trace: string[] = [];
  const e = { ...env, TOMATO_NOVEL: { fetch: backend } as unknown as Fetcher };
  const client = new Client({ name: "sdk-test", version: "1" });
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    fetch: async (input, init) => {
      const req = new Request(input as string, init as RequestInit);
      const method =
        req.method === "POST"
          ? (await req.clone().json<{ method: string }>()).method
          : req.method;
      const res = await gateway.fetch(req, e, ctx);
      trace.push(method + ":" + res.status);
      return res;
    },
  });
  await client.connect(transport);
  const { tools } = await client.listTools();
  async function call(
    name: string,
    args: Record<string, unknown>,
    error = false,
  ) {
    const r = await client.callTool({ name, arguments: args });
    const body = (r.content as { text: string }[])[0].text;
    const data = JSON.parse(body);
    expect(body).toBe(JSON.stringify(data));
    expect(body.length).toBeLessThanOrEqual(60000);
    expect(!!r.isError, name + " " + data.code).toBe(error);
    if (error) {
      expect(r).not.toHaveProperty("structuredContent");
      expect(data).toMatchObject({
        code: expect.any(String),
        message: expect.any(String),
        retryable: expect.any(Boolean),
        next_action: expect.any(String),
      });
    } else expect(r.structuredContent).toEqual(data);
    return data;
  }
  return { client, tools, trace, call };
}

export { env, ctx, backend, url, mock, reply, connect, waits, ok };
