import type { SafeAccountDto } from "../../shared/app-account-types";
import { expect, it, vi } from "vitest";
import { appAccountHttp } from "../../gateway/apps/http";
import {
  loginMethods,
  type AppAccountProvider,
} from "../../gateway/apps/provider";
import type { Env } from "../../gateway/env";
const account = {
  connected: false,
  session_status: "unbound" as const,
  display_name: null,
  account_id: null,
  connected_at: null,
  last_verified_at: null,
  last_error_code: null,
};
function provider(slug: string): AppAccountProvider {
  return {
    slug,
    appName: slug,
    getStatus: async () => ({
      account,
      qr_poll_interval_ms: 1000,
      qr_ttl_ms: 10000,
      limits: { cookie_max_chars: 100, password_max_chars: 50 },
    }),
    verify: async () => account,
    disconnect: vi.fn(),
    startQr: vi.fn(),
    pollQr: vi.fn(),
    sendSms: vi.fn(),
  };
}
it("requires complete capabilities per provider and rejects undeclared response fields", async () => {
  const a = provider("first"),
    b = provider("second");
  a.cancelQr = vi.fn();
  a.verifySms = vi.fn();
  a.connectCookie = vi.fn();
  expect(loginMethods(a)).toEqual(["qr", "sms", "cookie"]);
  expect(loginMethods(b)).toEqual([]);
  const call = (path: string, method = "GET") =>
    appAccountHttp(
      new Request("https://example.org/api/me/apps/" + path, { method }),
      {} as Env,
      { hash: "owner" },
      { first: a, second: b },
    );
  expect(await (await call("second")).json()).toMatchObject({
    methods: [],
    upstream_logout: false,
  });
  expect((await call("second?upstream_logout=true", "DELETE")).status).toBe(
    400,
  );
  expect(b.disconnect).not.toHaveBeenCalled();
  a.verify = async () => ({ ...account, extra: "PRIVATE" });
  const res = await call("first/verify", "POST");
  expect(res.status).toBe(502);
  expect(await res.text()).not.toContain("PRIVATE");
  expect((await call("second/verify", "POST")).status).toBe(200);
});

it("isolates polling, expiry and disconnect across providers for the same owner", async () => {
  let now = 0;
  function local(slug: string, ttl: number): AppAccountProvider {
    const p = provider(slug),
      status = p.getStatus;
    let state: SafeAccountDto = {
      ...account,
      account_id: slug,
      connected: true,
      session_status: "active",
    };
    return {
      ...p,
      getStatus: async (ctx) => ({ ...(await status(ctx)), account: state }),
      cancelQr: async () => {},
      pollQr: async (_, id) => {
        expect(id).toBe("attempt");
        if (now >= ttl)
          state = { ...state, connected: false, session_status: "expired" };
        return {
          attempt_id: id,
          status: state.connected ? "confirmed" : "expired",
          expires_at: ttl,
          account: state,
          error_code: null,
        };
      },
      disconnect: async () => {
        state = account;
        return { disconnected: true, upstream_logout: "not_requested" };
      },
    };
  }
  const providers = { first: local("first", 10), second: local("second", 20) };
  const call = async (path: string, method = "GET") => {
    const response = await appAccountHttp(
      new Request("https://example.org/api/me/apps/" + path, {
        method,
        ...(method === "POST"
          ? { body: JSON.stringify({ attempt_id: "attempt" }) }
          : {}),
      }),
      {} as Env,
      { hash: "owner" },
      providers,
    );
    expect(response.status).toBe(200);
    return response.json();
  };
  const before = await call("second");
  expect(before).toMatchObject({
    account: { connected: true, account_id: "second" },
  });
  expect(await call("first/poll", "POST")).toMatchObject({
    status: "confirmed",
    account: { account_id: "first" },
  });
  now = 11;
  expect(await call("first/poll", "POST")).toMatchObject({ status: "expired" });
  expect(await call("second")).toEqual(before);
  await call("first", "DELETE");
  expect(await call("first")).toMatchObject({
    account: { session_status: "unbound" },
  });
  expect(await call("second/poll", "POST")).toMatchObject({
    status: "confirmed",
    account: { account_id: "second" },
  });
  expect(await call("second")).toEqual(before);
});
