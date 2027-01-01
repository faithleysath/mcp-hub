import { refreshReason } from "./shared";
import type {
  ToolName,
  ToolArgs,
  ToolData,
  TomatoHandlerOutcome,
} from "../tools";
import { TomatoError } from "../errors";
import type { TomatoToolContext } from "../ports";
import {
  handleDiscoverCatalog,
  handleSearchBooks,
} from "./public/search-catalog";
import {
  handleGetBook,
  handleGetChapter,
  handleGetDirectory,
  handleSearchBookText,
} from "./public/book-chapter";
import { handleUserProfile } from "./profile";
import { handleListCommunity } from "./public/community-read";
import { handleGetProgress, handlePutProgress } from "./user/progress";
import { handleListMarks, handleListMessages } from "./user/marks-messages";
import { handleListShelf, handleUpdateShelf } from "./user/shelf";
import { handlePostCommunity } from "./user/community-write";
import {
  handleGetLibraryStatus,
  handleManageLibrary,
  handlePutMark,
  handleSearchLibrary,
} from "./local-handlers";

export async function executeTomatoTool<N extends ToolName>(
  name: N,
  args: ToolArgs<N>,
  ctx: TomatoToolContext,
): Promise<TomatoHandlerOutcome<N>> {
  let raw: Record<string, unknown>;
  switch (name) {
    case "search_books":
      raw = await handleSearchBooks(args as ToolArgs<"search_books">, ctx);
      break;
    case "discover_catalog":
      raw = await handleDiscoverCatalog(
        args as ToolArgs<"discover_catalog">,
        ctx,
      );
      break;
    case "get_book":
      raw = await handleGetBook(args as ToolArgs<"get_book">, ctx);
      break;
    case "get_directory":
      raw = await handleGetDirectory(args as ToolArgs<"get_directory">, ctx);
      break;
    case "get_chapter":
      raw = await handleGetChapter(args as ToolArgs<"get_chapter">, ctx);
      break;
    case "search_book_text":
      raw = await handleSearchBookText(
        args as ToolArgs<"search_book_text">,
        ctx,
      );
      break;
    case "list_user_profile":
      raw = await handleUserProfile(args as ToolArgs<"list_user_profile">, ctx);
      break;
    case "list_community":
      raw = await handleListCommunity(args as ToolArgs<"list_community">, ctx);
      break;
    case "post_community":
      raw = await handlePostCommunity(args as ToolArgs<"post_community">, ctx);
      break;
    case "list_shelf":
      raw = await handleListShelf(args as ToolArgs<"list_shelf">, ctx);
      break;
    case "update_shelf":
      raw = await handleUpdateShelf(args as ToolArgs<"update_shelf">, ctx);
      break;
    case "get_progress":
      raw = await handleGetProgress(args as ToolArgs<"get_progress">, ctx);
      break;
    case "put_progress":
      raw = await handlePutProgress(args as ToolArgs<"put_progress">, ctx);
      break;
    case "list_marks":
      raw = await handleListMarks(args as ToolArgs<"list_marks">, ctx);
      break;
    case "put_mark":
      raw = await handlePutMark(args as ToolArgs<"put_mark">, ctx);
      break;
    case "list_messages":
      raw = await handleListMessages(args as ToolArgs<"list_messages">, ctx);
      break;
    case "search_library":
      raw = await handleSearchLibrary(args as ToolArgs<"search_library">, ctx);
      break;
    case "get_library_status":
      raw = await handleGetLibraryStatus(
        args as ToolArgs<"get_library_status">,
        ctx,
      );
      break;
    case "manage_library":
      raw = await handleManageLibrary(args as ToolArgs<"manage_library">, ctx);
      break;
    default: {
      const _exhaustive: never = name;
      void _exhaustive;
      throw new TomatoError("INVALID_ARGUMENTS", "Unknown tomato tool");
    }
  }
  const {
    _trace,
    _enrich,
    [refreshReason]: refreshErrorCode,
    ...data
  } = raw as Record<string, unknown> & {
    [refreshReason]?: string | null;
    _trace?: string[];
    _enrich?: TomatoHandlerOutcome<N>["enrich"];
  };
  return {
    data: data as ToolData<N>,
    ...(refreshErrorCode !== undefined ? { refreshErrorCode } : {}),
    ...(_enrich ? { enrich: _enrich } : {}),
    trace: Array.isArray(_trace) ? _trace : [],
  };
}
