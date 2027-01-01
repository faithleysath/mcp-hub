import { it, expect, vi } from "vitest";
import { DirectFetchTransport } from "../../servers/netease-music/protocol/transport";
import { bodyLimit } from "../../servers/netease-music/protocol/crypto-eapi";
import {
  accountWorkflow,
  refreshDue,
} from "../../servers/netease-music/account/workflow";
import { createProtocol } from "../../servers/netease-music/protocol/lanes";
it("refuses redirects, oversized bodies and unexpected headers", async () => {
  const fetcher = vi.fn(async (_url: string, init: RequestInit) => {
    expect(init.redirect).toBe("manual");
    expect(init.signal).toBeDefined();
    expect(new Headers(init.headers).has("Referer")).toBe(false);
    return new Response(null, { status: 307 });
  });
  vi.stubGlobal("fetch", fetcher);
  try {
    const transport = new DirectFetchTransport(),
      signal = new AbortController().signal;
    const request = () =>
      transport.send({ endpoint: "like", body: "", cookie: "" }, signal);
    await expect(request()).rejects.toThrow("UPSTREAM_REJECTED");
    expect(fetcher).toHaveBeenCalledTimes(1);
    fetcher.mockResolvedValueOnce(new Response(new Uint8Array(bodyLimit + 1)));
    await expect(request()).rejects.toThrow("RESPONSE_TOO_LARGE");
  } finally {
    vi.unstubAllGlobals();
  }
});
it("cancels only the first waiter while shared guest registration continues", async () => {
  let release!: () => void;
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  const first = new AbortController(),
    second = new AbortController();
  const device = {
    deviceId: crypto.randomUUID(),
    sDeviceId: crypto.randomUUID(),
  };
  const send = vi.fn(
    async ({ endpoint }: { endpoint: string }, signal: AbortSignal) => {
      if (endpoint === "register") {
        await ready;
        signal.throwIfAborted();
        return { data: { code: 200 }, cookies: ["MUSIC_A=guest-test"] };
      }
      return { data: { code: 200 }, cookies: [] };
    },
  );
  const read = (signal: AbortSignal) =>
    createProtocol({ send }, device).anon.request("search", {}, signal);
  const a = read(first.signal),
    b = read(second.signal);
  first.abort();
  expect(send.mock.calls[0]?.[1].aborted).toBe(false);
  await expect(a).rejects.toBe(first.signal.reason);
  release();
  await expect(b).resolves.toEqual({ code: 200 });
  await read(second.signal);
  expect(send.mock.calls.map(([s]) => s.endpoint)).toEqual([
    "register",
    "search",
    "search",
  ]);
});
it("maps QR states, verifies before accepting a session and rejects ambiguous cookies", async () => {
  let code = 800;
  const flow = accountWorkflow(
    async (endpoint) =>
      endpoint === "verify"
        ? {
            data: { code: 200, profile: { userId: 123, nickname: null } },
            cookies: [],
          }
        : {
            data: { code },
            cookies: ["MUSIC_U=synthetic-only-value"],
          },
    new AbortController().signal,
  );
  for (const status of ["expired", "new", "scanned", "confirmed"]) {
    expect((await flow.pollQr({ key: "test" })).status).toBe(status);
    code++;
  }
  await expect(
    flow.connectCookie("MUSIC_U=duplicate;MUSIC_U=other"),
  ).rejects.toThrow("INVALID_COOKIE");
  expect(refreshDue(0, 43200000)).toBe(true);
  expect(refreshDue(0, 43199999)).toBe(false);
});
