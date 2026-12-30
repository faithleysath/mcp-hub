import { TomatoError, TomatoInputError } from "../../errors";
import type { TomatoToolContext } from "../../ports";
import { getChapterRow, loadChapterFromR2 } from "../shared";
import type { ToolInput } from "../../tools";
import { asRecord } from "../../protocol/json";
import { writeMeta } from "./shared";

export async function handlePostCommunity(
  args: ToolInput<"post_community">,
  ctx: TomatoToolContext,
) {
  const action = args.action;
  if (action === "add_book_review") {
    if (!args.book_id || !args.text)
      throw new TomatoInputError("book_id and text are required");
    if (args.score !== undefined && args.score % 2 !== 0)
      throw new TomatoInputError("score must be an even number");
  } else if (action === "add_para_comment") {
    if (
      !args.book_id ||
      !args.item_id ||
      args.para_index === undefined ||
      !args.text
    )
      throw new TomatoInputError(
        "book_id, item_id, para_index and text are required",
      );
  } else if (action === "add_reply") {
    if (
      !args.item_id ||
      !args.reply_to_comment_id ||
      !args.reply_to_user_id ||
      !args.text
    )
      throw new TomatoInputError("reply target fields and text are required");
  } else if (action === "react") {
    if (!args.object_id || !args.reaction)
      throw new TomatoInputError("object_id and reaction are required");
  } else if (action === "delete_comment") {
    if (!args.book_id || !args.comment_id)
      throw new TomatoInputError("删除评论需同时提供 book_id 与 comment_id");
  } else if (action === "delete_reply") {
    if (!args.book_id || !args.parent_comment_id || !args.reply_id)
      throw new TomatoInputError(
        "删除回复需同时提供 book_id、parent_comment_id 与 reply_id",
      );
  } else throw new TomatoInputError("Unsupported action");

  let enriched: ToolInput<"post_community"> & { item_version?: string } = { ...args };
  if (
    (action === "add_para_comment" || action === "add_reply") &&
    args.item_id
  ) {
    const ch = await getChapterRow(ctx.db, args.item_id);
    const bookId =
      args.book_id ?? (ch?.book_id ? String(ch.book_id) : undefined);
    const needsPara =
      args.para_content === undefined && args.para_index !== undefined;
    let paraContent = args.para_content ?? "";
    if (needsPara && ch?.active_r2_key) {
      const body = await loadChapterFromR2(ctx, ch!);
      const found = body?.paragraphs.find(
        (p) => p.idx === Number(args.para_index),
      );
      if (found) paraContent = found.text.slice(0, 500);
    }
    enriched = {
      ...enriched,
      ...(bookId ? { book_id: bookId } : {}),
      para_content: paraContent,
      ...(ch?.upstream_version ? { item_version: String(ch.upstream_version) } : {}),
    };
    if (action === "add_reply" && !bookId)
      throw new TomatoInputError(
        "book_id is required and could not be resolved from item_id",
      );
  }

  const r = await ctx.api.usr.communityWrite(action, enriched);
  const data = asRecord(r.data);
  if (data.ok !== true)
    throw new TomatoError(
      "INVALID_RESPONSE",
      "Invalid community write response",
    );
  if (enriched.book_id)
    await ctx.db
      .prepare("UPDATE tomato_snapshots SET stale_hint = 1 WHERE entity_id = ?")
      .bind(String(enriched.book_id))
      .run();
  return {
    action,
    ...data,
    ok: true as const,
    ...writeMeta(ctx),
    _trace: r.trace,
  };
}
