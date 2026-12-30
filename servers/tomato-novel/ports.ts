import type { PublicRecipes } from "./protocol/engine-public";
import type { UserRecipes } from "./protocol/engine-user";

export interface LibraryBlobStore {
  put(
    key: string,
    body: Uint8Array,
    opts?: {
      contentType?: string;
      customMetadata?: Record<string, string>;
      onlyIfAbsent?: boolean;
    },
  ): Promise<boolean>;
  get(key: string): Promise<{ key: string; bytes: Uint8Array } | null>;
  delete(keys: string | string[]): Promise<void>;
  list(
    prefix: string,
    cursor?: string,
    limit?: number,
  ): Promise<{ keys: string[]; cursor?: string; truncated: boolean }>;
}

export interface TomatoApi {
  pub: PublicRecipes;
  usr: UserRecipes;
}

export type AccountMirror = {
  connected: boolean;
  connected_at?: number | null;
  auth_method?: import("../../shared/app-account-types").AppLoginMethod | null;
  last_error_code?: string | null;
  session_status: "unbound" | "active" | "expired" | "unknown";
  account_id: string | null;
  display_name: string | null;
  last_verified_at: number | null;
};

export interface TomatoToolContext {
  db: D1Database;
  library: LibraryBlobStore;
  files?: import("../../shared/files-port").FilesPort;
  api: TomatoApi;
  signal: AbortSignal;
  now: () => number;
  wakeArchive: () => Promise<void>;
  runArchiveSliceNow?: (bookId: string) => Promise<unknown>;
  account?: AccountMirror;
  accountScope?: string;
  withActiveBinding?: (write: () => Promise<void>) => Promise<void>;
  verifyAccount?: () => Promise<AccountMirror>;
}

export function chapterKeyParts(
  bookId: string,
  itemId: string,
  contentHash: string,
) {
  return `tomato/chapters/${bookId}/${itemId}/${contentHash}.json.gz`;
}
