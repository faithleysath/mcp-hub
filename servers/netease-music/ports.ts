import type { BusinessEndpoint, Input } from "./protocol/endpoints";
import type { musicCache } from "./storage/cache";
import type { snapshotStore } from "./storage/snapshots";
export type MusicApi<L extends "anon" | "user"> = {
  observe?: import("../../shared/drift").Observer;
  request(
    endpoint: BusinessEndpoint<L>,
    input: Input,
    signal: AbortSignal,
  ): Promise<unknown>;
};
import type { FilesPort } from "../../shared/files-port";
export type NeteaseContext = {
  readBytes: FilesPort["readBytes"];
  signal: AbortSignal;
  now: () => number;
  anon: MusicApi<"anon">;
  publicCache: ReturnType<typeof musicCache>;
  sessionStatus: string;
  binding?: () => Promise<{
    account_id: string | null;
    display_name: string | null;
    auth_method: string | null;
    connected_at: number | null;
    last_verified_at: number | null;
    last_refreshed_at: number | null;
    last_error_code: string | null;
  }>;
  user: null | {
    id: string;
    checkBinding: () => Promise<void>;
    status: (verify: boolean) => Promise<{ vip_type: number | null }>;
    api: MusicApi<"user">;
    cache: ReturnType<typeof musicCache>;
    snapshots: ReturnType<typeof snapshotStore>;
    withPlaylistLock<T>(
      run: (
        signal: AbortSignal,
        checkedDeadline: () => Promise<number>,
      ) => Promise<T>,
    ): Promise<T>;
  };
};
