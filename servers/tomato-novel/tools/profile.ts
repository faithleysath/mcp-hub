import { z } from "zod";
import { encodeCursor, decodeCursor } from "../../../shared/contracts";
import { TomatoInputError } from "../errors";
import type { TomatoToolContext } from "../ports";
import type { ToolArgs } from "../tools";
import { asArray, asRecord } from "../protocol/json";
import { cleanText, optionalInt } from "./parsers";
import { bindingStart, localMeta } from "./shared";

export async function handleUserProfile(
  a: ToolArgs<"list_user_profile">,
  ctx: TomatoToolContext,
) {
  if (a.view === "shelf") {
    if (
      !a.user_id ||
      a.tab_type !== undefined ||
      a.sub_tab_type !== undefined ||
      a.max_pages !== undefined ||
      a.cursor !== undefined
    )
      throw new TomatoInputError(
        "公开书架需 user_id，分类用 tab_name，翻页用 offset",
      );
    const offset = a.offset ?? 0;
    const { data, trace } = await ctx.api.pub.publicShelf(
      a.user_id,
      a.tab_name ?? "",
      offset,
      a.limit,
    );
    const rows = asArray(data.items);
    const book = (v: unknown) => {
      const x = asRecord(v),
        book_id = String(x.book_id ?? "");
      return /^\d{1,24}$/.test(book_id)
        ? [
            {
              book_id,
              title: cleanText(x.book_name, 120),
              author: cleanText(x.author, 80),
            },
          ]
        : [];
    };
    const shelf = rows.flatMap((v) => {
      const x = asRecord(v),
        list = asRecord(x.booklist),
        info = asRecord(list.base_info);
      if (x.relative_type === 1)
        return book(x.book).map((b) => ({ books: [b] }));
      if (
        x.relative_type !== 7 ||
        list.all_book_is_privacy === true ||
        !info.group_name
      )
        return [];
      return [
        {
          group_id: String(info.group_id ?? "") || undefined,
          group_name: cleanText(info.group_name, 100),
          books: asArray(list.bookinfos).slice(0, 5).flatMap(book),
        },
      ];
    });
    const categories = asArray(data.bookshelf_tab).map((v) => ({
      tab_name: cleanText(asRecord(v).tab_name, 100),
      count: optionalInt(asRecord(v).count),
    }));
    return {
      ...localMeta(ctx, { lane: "public", source: "upstream", cached: false }),
      _trace: trace,
      items: [],
      shelf,
      categories,
      total: optionalInt(data.total),
      scanned: rows.length,
      complete: data.has_more === false && shelf.length === rows.length,
      next_cursor: null,
      next_offset: data.has_more && rows.length ? offset + rows.length : null,
    };
  }
  if (a.tab_name !== undefined || a.offset !== undefined)
    throw new TomatoInputError("仅公开书架接受 tab_name 和 offset");
  const self = a.user_id === undefined;
  if (self) bindingStart(ctx);
  const userId = a.user_id ?? ctx.account?.account_id;
  if (!userId) throw new TomatoInputError("请连接本人账号或指定公开 user_id");
  const top = a.view === "most_liked";
  if (
    (!top && a.max_pages !== undefined) ||
    (a.view !== "items" && a.cursor !== undefined) ||
    (a.view === "items" && a.tab_type === undefined) ||
    (a.view === "tabs" &&
      (a.tab_type !== undefined || a.sub_tab_type !== undefined))
  )
    throw new TomatoInputError("请核对主页视图、栏目和翻页参数");
  const trace: string[] = [];
  async function read(tab?: number, cursor = "") {
    const query = {
      userId: userId!,
      ...(tab === undefined ? {} : { tab }),
      ...(tab !== undefined && a.sub_tab_type !== undefined
        ? { sub: a.sub_tab_type }
        : {}),
      cursor,
    };
    const page = await (self
      ? ctx.api.usr.ownProfile(query)
      : ctx.api.pub.userProfile(query));
    trace.push(...page.trace);
    return page;
  }
  const base = () => ({
    ...localMeta(ctx, {
      lane: self ? "user" : "public",
      source: "upstream",
      cached: false,
    }),
    _trace: trace,
  });
  let tab = a.tab_type;
  if (tab === undefined) {
    const { tabs } = await read();
    if (!top)
      return {
        ...base(),
        tabs,
        items: [],
        complete: true,
        scanned: 0,
        next_cursor: null,
      };
    tab = tabs.find((t) => t.name === "讨论")?.tab_type;
    if (tab === undefined)
      throw new TomatoInputError("未找到讨论栏目，请从 tabs 选择 tab_type");
  }
  const scope = JSON.stringify([
    self ? (ctx.accountScope ?? "self") : userId,
    tab,
    a.sub_tab_type,
  ]);
  let cursor = "",
    skip = 0;
  if (a.cursor) {
    try {
      ({ cursor, skip } = decodeCursor(
        a.cursor,
        z.strictObject({
          scope: z.literal(scope),
          cursor: z.string().max(1024),
          skip: z.int().nonnegative(),
        }),
      ));
    } catch {
      throw new TomatoInputError("请沿用原用户和栏目返回的游标");
    }
  }
  let scanned = 0,
    complete = true,
    next_cursor: string | null = null;
  const items = [];
  const seen = new Set<string>();
  for (let i = 0; i < (top ? (a.max_pages ?? 3) : 1); i++) {
    seen.add(cursor);
    const page = await read(tab, cursor);
    scanned += page.scanned;
    complete &&=
      page.items.length === page.scanned &&
      (!top || page.items.every((x) => x.digg_count !== undefined));
    items.push(...page.items.slice(skip));
    if (!top && items.length > a.limit) {
      next_cursor = encodeCursor({ scope, cursor, skip: skip + a.limit });
      complete = false;
      break;
    }
    if (!page.more) break;
    if (!page.cursor || seen.has(page.cursor)) {
      complete = false;
      break;
    }
    cursor = page.cursor;
    if (!top) {
      next_cursor = encodeCursor({ scope, cursor, skip: 0 });
      complete = false;
      break;
    }
    if (i + 1 === (a.max_pages ?? 3)) complete = false;
  }
  if (top) items.sort((a, b) => (b.digg_count ?? -1) - (a.digg_count ?? -1));
  return {
    ...base(),
    items: items.slice(0, a.limit),
    complete,
    scanned,
    next_cursor,
  };
}
