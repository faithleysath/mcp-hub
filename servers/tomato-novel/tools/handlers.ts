import { refreshReason } from "./shared";
import type { Handlers } from "../../../shared/mcp";
import type { tools, ToolName } from "../tools";
import { TomatoError } from "../errors";
import type { TomatoToolContext } from "../ports";
import {
  handleDiscoverCatalog,
  handleGetBook,
  handleGetChapter,
  handleGetDirectory,
  handleListCommunity,
  handleSearchBookText,
  handleSearchBooks,
} from "./public-handlers";
import {
  handleGetProgress,
  handleListMarks,
  handleListMessages,
  handleListShelf,
  handlePostCommunity,
  handlePutProgress,
  handleUpdateShelf,
} from "./user-handlers";
import {
  handleGetLibraryStatus,
  handleManageLibrary,
  handlePutMark,
  handleSearchLibrary,
} from "./local-handlers";

const HANDLERS = {
  search_books: handleSearchBooks,
  discover_catalog: handleDiscoverCatalog,
  get_book: handleGetBook,
  get_directory: handleGetDirectory,
  get_chapter: handleGetChapter,
  search_book_text: handleSearchBookText,
  list_community: handleListCommunity,
  post_community: handlePostCommunity,
  list_shelf: handleListShelf,
  update_shelf: handleUpdateShelf,
  get_progress: handleGetProgress,
  put_progress: handlePutProgress,
  list_marks: handleListMarks,
  put_mark: handlePutMark,
  list_messages: handleListMessages,
  search_library: handleSearchLibrary,
  get_library_status: handleGetLibraryStatus,
  manage_library: handleManageLibrary,
} satisfies Handlers<typeof tools, TomatoToolContext>;

export async function executeTomatoTool(
  name: ToolName,
  args: Record<string, unknown>,
  ctx: TomatoToolContext,
): Promise<{
  data: Record<string, unknown>;
  trace: string[];
  refreshErrorCode?: string | null | undefined;
}> {
  const fn: (
    a: Record<string, unknown>,
    ctx: TomatoToolContext,
  ) => Promise<Record<string, unknown>> = HANDLERS[name];
  if (!fn) throw new TomatoError("INVALID_ARGUMENTS", "Unknown tomato tool");
  const raw = await fn(args, ctx);
  const {
    _trace,
    [refreshReason]: refreshErrorCode,
    ...data
  } = raw as Record<string, unknown> & {
    [refreshReason]?: string | null;
    _trace?: string[];
  };
  return { data, refreshErrorCode, trace: Array.isArray(_trace) ? _trace : [] };
}
