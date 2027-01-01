import { MusicError } from "../../../servers/netease-music/errors";
import type { Env } from "../../env";
import { services } from "../../../shared/services";
import { AppHttpError, type AppAccountProvider } from "../../apps/provider";
import { encodeQrMatrix } from "../../apps/qr-matrix";
import { createAppAccountPort } from "../../policy/app-accounts";
import {
  accountWorkflow,
  accountSchemas,
  refreshDue,
} from "../../../servers/netease-music/account/workflow";
import { createProtocol } from "../../../servers/netease-music/protocol/lanes";
import { DirectFetchTransport } from "../../../servers/netease-music/protocol/transport";
import { stateStore } from "../../../servers/netease-music/storage/state";
const slug = "netease-music";
export function account(env: Env) {
  if (!env.NETEASE_DB)
    throw new AppHttpError(
      503,
      "STORAGE_UNAVAILABLE",
      "Music service unavailable",
    );
  const port = (() => {
    try {
      return createAppAccountPort(env, slug, accountSchemas);
    } catch {
      throw new MusicError("VAULT_UNAVAILABLE");
    }
  })();
  const state = stateStore(env.NETEASE_DB);
  async function protocol() {
    return createProtocol(
      new DirectFetchTransport(),
      await state.device(),
      env.trace?.telemetry?.observe,
    );
  }
  async function workflow(signal: AbortSignal) {
    return accountWorkflow((await protocol()).account, signal);
  }
  async function current(signal: AbortSignal) {
    return port.refreshIfDue(
      refreshDue,
      async (credentials, linked) =>
        (await workflow(linked)).refresh(credentials),
      signal,
    );
  }
  async function verify(
    live: NonNullable<Awaited<ReturnType<typeof current>>>,
    signal: AbortSignal,
  ) {
    try {
      const identity = await (await workflow(signal)).verify(live.credentials);
      if (!(await port.verify(live, identity)))
        throw new MusicError("BINDING_CHANGED");
      await state.project(live.binding_epoch, identity.vip_type, null);
      return { vip_type: identity.vip_type };
    } catch (error) {
      if (error instanceof MusicError && error.code === "AUTH_EXPIRED")
        await port.invalidate(live);
      throw error;
    }
  }
  return { port, state, protocol, workflow, current, verify };
}
export const musicAccount = {
  slug,
  appName: services.find((s) => s.slug === slug)!.account.appName,
  async getStatus({ env }) {
    return {
      account: await account(env).port.status(),
      qr_poll_interval_ms: 2000,
      qr_ttl_ms: 180000,
      limits: { cookie_max_chars: 16384 },
    };
  },
  async startQr({ env, signal, ownerHash }) {
    const { port, workflow } = account(env);
    const { url, ...attempt } = await port.startQr(ownerHash, async () =>
      (await workflow(signal)).startQr(),
    );
    const matrix = encodeQrMatrix(url);
    return {
      ...attempt,
      method: "qr",
      status: "new",
      size: matrix.length,
      matrix,
    };
  },
  async pollQr({ env, signal, ownerHash }, id) {
    const { port, workflow } = account(env);
    return port.pollQr(ownerHash, id, async (secret) =>
      (await workflow(signal)).pollQr(secret),
    );
  },
  async cancelQr({ env, ownerHash }, id) {
    await account(env).port.cancelQr(ownerHash, id);
  },
  async connectCookie({ env, signal }, cookie) {
    const { port, workflow } = account(env);
    try {
      if (
        !(await port.connectCookie(async () =>
          (await workflow(signal)).connectCookie(cookie),
        ))
      )
        throw new AppHttpError(
          409,
          "SUPERSEDED_BY_NEWER_LOGIN",
          "Connection changed",
        );
    } catch (e) {
      if (e instanceof AppHttpError) throw e;
      throw new AppHttpError(422, "LOGIN_FAILED", "Could not verify account");
    }
    return port.status();
  },
  async verify({ env, signal }) {
    const { port, verify } = account(env),
      live = await port.current();
    if (live)
      try {
        await verify(live, signal);
      } catch (e) {
        if (!(e instanceof MusicError && e.code === "AUTH_EXPIRED"))
          throw new AppHttpError(
            502,
            "VERIFY_FAILED",
            "Could not verify account",
          );
      }
    return port.status();
  },
  async disconnect({ env }) {
    await account(env).port.disconnect();
    return { disconnected: true, upstream_logout: "not_requested" };
  },
} satisfies AppAccountProvider & { slug: typeof slug };
