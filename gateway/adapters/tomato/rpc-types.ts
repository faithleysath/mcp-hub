import type { FailureCode } from "../../../shared/failure";
import type { SafeAccountDto } from "../../apps/provider";

export type RpcErr = {
  ok: false;
  status: number;
  code: string;
  message: string;
  retryable?: boolean;
  retryAfterSec?: number;
};

export type RpcResult<T> = { ok: true; value: T } | RpcErr;

export type MethodRpcResult =
  | { ok: true; value: unknown }
  | {
      ok: false;
      code: FailureCode;
      safeMessage: string;
      retryable: boolean;
      retryAfterSec?: number;
      httpStatus?: number;
      upstreamCode?: number | string;
      trace?: string[];
    };

export type TomatoRuntimeRpc = {
  invokeMethod(req: {
    target: "pub" | "usr";
    method: string;
    args: unknown[];
  }): Promise<MethodRpcResult>;
  getAccountStatus(): Promise<RpcResult<unknown>>;
  startQrLogin(ownerHash: string): Promise<RpcResult<unknown>>;
  pollQrLogin(
    ownerHash: string,
    attemptId: string,
  ): Promise<RpcResult<unknown>>;
  cancelQrLogin(
    ownerHash: string,
    attemptId: string,
  ): Promise<RpcResult<{ cancelled: true }>>;
  connectCookie(cookieHeader: string): Promise<RpcResult<SafeAccountDto>>;
  verifySession(): Promise<RpcResult<SafeAccountDto>>;
  disconnectSession(upstreamLogout: boolean): Promise<
    RpcResult<{
      disconnected: true;
      upstream_logout: "confirmed" | "not_requested" | "unconfirmed";
    }>
  >;
  wakeArchive(): Promise<{ ok: true }>;
  runArchiveSlice(bookId?: string): Promise<unknown>;
  reconcileFromCron(): Promise<{
    rearmed_jobs: number;
    snapshot_exported: boolean;
    snapshot_week: string | null;
  }>;
};
