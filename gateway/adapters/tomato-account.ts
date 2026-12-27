import type { Env } from "../env";
import type {
  AppAccountProvider,
  AppLoginMethod,
  ProviderContext,
  SafeAccountDto,
} from "../apps/provider";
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
  readonly appName = "番茄小说";
  readonly methods: readonly AppLoginMethod[] = ["qr", "cookie"];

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
    return unwrap(await this.stub(ctx.env).getAccountStatus()) as Awaited<
      ReturnType<AppAccountProvider["getStatus"]>
    >;
  }

  async startQr(ctx: ProviderContext) {
    return unwrap(
      await this.stub(ctx.env).startQrLogin(ctx.ownerHash),
    ) as Awaited<ReturnType<NonNullable<AppAccountProvider["startQr"]>>>;
  }

  async pollQr(ctx: ProviderContext, attemptId: string) {
    return unwrap(
      await this.stub(ctx.env).pollQrLogin(ctx.ownerHash, attemptId),
    ) as Awaited<ReturnType<NonNullable<AppAccountProvider["pollQr"]>>>;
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
