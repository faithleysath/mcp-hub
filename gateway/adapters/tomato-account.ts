import type { SafeAccountDto } from "../../shared/app-account-types";
import { services } from "../../shared/services";
import type { Env } from "../env";
import type { AppAccountProvider, ProviderContext } from "../apps/provider";
import { AppHttpError } from "../apps/provider";
import type { RpcResult, TomatoRuntimeRpc } from "./tomato/rpc-types";

function unwrap<T>(r: RpcResult<T>): T {
  if (r.ok) return r.value;
  throw new AppHttpError(
    r.status,
    r.code,
    r.message,
    Boolean(r.retryable),
    r.retryAfterSec,
  );
}

export class TomatoAccountProvider implements AppAccountProvider {
  readonly slug = "tomato-novel";
  readonly appName = services.find((s) => s.slug === this.slug)!.account
    .appName;
  readonly upstreamLogout = true;

  private stub(env: Env): TomatoRuntimeRpc {
    const ns = env.TOMATO_RUNTIME;
    if (!ns)
      throw new AppHttpError(
        503,
        "STORAGE_UNAVAILABLE",
        "Account runtime unavailable",
        true,
      );
    return ns.get(
      ns.idFromName("tomato-runtime"),
    ) as unknown as TomatoRuntimeRpc;
  }

  async getStatus(ctx: ProviderContext) {
    return unwrap(await this.stub(ctx.env).getAccountStatus());
  }

  async startQr(ctx: ProviderContext) {
    return unwrap(await this.stub(ctx.env).startQrLogin(ctx.ownerHash));
  }

  async pollQr(ctx: ProviderContext, attemptId: string) {
    return unwrap(
      await this.stub(ctx.env).pollQrLogin(ctx.ownerHash, attemptId),
    );
  }

  async cancelQr(ctx: ProviderContext, attemptId: string): Promise<void> {
    unwrap(await this.stub(ctx.env).cancelQrLogin(ctx.ownerHash, attemptId));
  }

  async connectCookie(
    ctx: ProviderContext,
    cookieHeader: string,
  ): Promise<SafeAccountDto> {
    return unwrap(await this.stub(ctx.env).connectCookie(cookieHeader));
  }

  async verify(ctx: ProviderContext): Promise<SafeAccountDto> {
    return unwrap(await this.stub(ctx.env).verifySession());
  }

  async disconnect(ctx: ProviderContext, upstreamLogout: boolean) {
    return unwrap(await this.stub(ctx.env).disconnectSession(upstreamLogout));
  }
}
