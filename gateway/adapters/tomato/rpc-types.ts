import type { FailureCode } from "../../../shared/failure";
import type {
  SafeAccountDto,
  ProviderStatus,
  QrStartDto,
  QrPollDto,
  DisconnectDto,
} from "../../../shared/app-account-types";

export type RpcErr = {
  ok: false;
  status: number;
  code: string;
  message: string;
  retryable?: boolean;
  retryAfterSec?: number | undefined;
};

export type RpcResult<T> = { ok: true; value: T } | RpcErr;

export type MethodRpcResult =
  | { ok: true; value: unknown }
  | {
      ok: false;
      code: FailureCode;
      reason?: import("../failures").AccountReason | undefined;
      safeMessage: string;
      retryable: boolean;
      retryAfterSec?: number | undefined;
      httpStatus?: number | undefined;
      upstreamCode?: number | string | undefined;
      trace?: string[] | undefined;
    };

export type TomatoRuntimeRpc = {
  invokeMethod(req: {
    target: "pub" | "usr";
    method: string;
    args: unknown[];
  }): Promise<MethodRpcResult>;
  getAccountStatus(): Promise<RpcResult<ProviderStatus>>;
  startQrLogin(ownerHash: string): Promise<RpcResult<QrStartDto>>;
  pollQrLogin(
    ownerHash: string,
    attemptId: string,
  ): Promise<RpcResult<QrPollDto>>;
  cancelQrLogin(
    ownerHash: string,
    attemptId: string,
  ): Promise<RpcResult<{ cancelled: true }>>;
  connectCookie(cookieHeader: string): Promise<RpcResult<SafeAccountDto>>;
  verifySession(): Promise<RpcResult<SafeAccountDto>>;
  disconnectSession(upstreamLogout: boolean): Promise<RpcResult<DisconnectDto>>;
  wakeArchive(): Promise<{ ok: true }>;
  runArchiveSlice(bookId?: string): Promise<unknown>;
  reconcileFromCron(): Promise<{
    rearmed_jobs: number;
    snapshot_exported: boolean;
    snapshot_week: string | null;
  }>;
};
