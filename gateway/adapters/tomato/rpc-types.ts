import type { FailureCode } from "../../../shared/failure";
import type { LaneRuntimePorts } from "../../../servers/tomato-novel/protocol/lanes";
import type { PublicRecipes } from "../../../servers/tomato-novel/protocol/engine-public";
import type { UserRecipes } from "../../../servers/tomato-novel/protocol/engine-user";
import type { TomatoProtocolEngine } from "../../../servers/tomato-novel/protocol/engine";

export type UserSessionPorts = Required<
  Pick<
    LaneRuntimePorts,
    "getUserSession" | "applyUserSetCookies" | "markUserExpired"
  >
>;
export type MethodRpcResult = {
  doTelemetry?: {
    drift?: import("../../../shared/drift").Drift[];
    duration_ms: number;
    phases: {
      stage:
        | "device.lock"
        | "device.register"
        | "device.restore"
        | "device.lookup"
        | "session";
      offset_ms: number;
      duration_ms: number;
      memory_hit?: boolean;
    }[];
    lanes: {
      pacing_ms: number;
      lane: string;
      queued_ms: number;
      duration_ms: number;
      offset_ms: number;
      status?: number;
    }[];
  };
} & (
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
    }
);

/** The runtime allow-list and the compile-time method names have one owner. */
export const RUNTIME_RPC_METHODS = {
  pub: {
    search: true,
    discover: true,
    bookDetail: true,
    bookView: true,
    resolveLink: true,
    directory: true,
    itemInfo: true,
    summaries: true,
    searchBookText: true,
    fetchBatch155: true,
    readChapter: true,
    communityRead: true,
    publicShelf: true,
    userProfile: true,
  },
  usr: {
    communityWrite: true,
    shelfList: true,
    shelfFolders: true,
    readStatDetail: true,
    ownProfile: true,
    shelfWrite: true,
    progressList: true,
    progressUpload: true,
    marksRemote: true,
    messages: true,
  },
} as const satisfies Record<"pub" | "usr", Record<string, true>>;

export type PublicRpcMethods = Pick<
  PublicRecipes,
  keyof typeof RUNTIME_RPC_METHODS.pub
>;
export type UserRpcMethods = Pick<
  UserRecipes,
  keyof typeof RUNTIME_RPC_METHODS.usr
>;
type Calls<T extends object> = {
  [K in keyof T]: T[K] extends (...args: infer A) => Promise<infer R>
    ? {
        target: T extends PublicRpcMethods ? "pub" : "usr";
        method: K;
        args: A;
        result: R;
      }
    : never;
}[keyof T];
export type TypedRpcRequest = Calls<PublicRpcMethods> | Calls<UserRpcMethods>;

export type TomatoRuntimeRpc = {
  invokeMethod(
    req: {
      target: "pub" | "usr";
      method: string;
      args: unknown[];
      trace?: { trace_id: string; call_id: string };
    },
    session?: UserSessionPorts,
  ): Promise<MethodRpcResult>;
  runAccount(task: () => Promise<void>): Promise<void>;
  wakeArchive(): Promise<{ ok: true }>;
  runArchiveSlice(
    bookId?: string,
    trace?: { trace_id: string; call_id: string },
  ): Promise<unknown>;
  reconcileFromCron(): Promise<{
    rearmed_jobs: number;
    snapshot_exported: boolean;
    snapshot_week: string | null;
  }>;
};

export async function invokeRuntimeMethod(
  engine: TomatoProtocolEngine,
  req: { target: unknown; method: unknown; args: unknown },
): Promise<MethodRpcResult> {
  if (
    (req.target !== "pub" && req.target !== "usr") ||
    typeof req.method !== "string" ||
    !Array.isArray(req.args) ||
    !Object.hasOwn(RUNTIME_RPC_METHODS[req.target], req.method)
  )
    return {
      ok: false,
      code: "INVALID_ARGUMENTS",
      safeMessage: "Unsupported protocol method",
      retryable: false,
    };
  const value = await invokeTypedRuntimeMethod(engine, req as TypedRpcRequest);
  return { ok: true, value };
}

function invokeTypedRuntimeMethod(
  engine: TomatoProtocolEngine,
  req: TypedRpcRequest,
): Promise<unknown> {
  const target = engine[req.target];
  const fn = target[req.method as keyof typeof target];
  if (typeof fn !== "function")
    throw new TypeError("Unsupported protocol method");
  return Reflect.apply(fn, target, req.args) as Promise<unknown>;
}

export function tomatoRuntimeStub(
  namespace: DurableObjectNamespace,
): TomatoRuntimeRpc {
  // Workerd stubs expose dynamic methods at runtime. This is the sole adapter boundary.
  return namespace.get(
    namespace.idFromName("tomato-runtime"),
  ) as unknown as TomatoRuntimeRpc;
}
