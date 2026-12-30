import { selectByIds } from "../../../../shared/d1";
import { createHash } from "node:crypto";
import { TomatoError, TomatoInputError } from "../../errors";
import { FRESHNESS_SECONDS } from "../../freshness/matrix";
import { readWithSnapshot } from "../../freshness/coordinator";
import { saveChapterBody, timestampMs } from "../../storage/library-store";
import { tokenizeForIndex } from "../../search/bigram";
import type { TomatoToolContext } from "../../ports";
import {
  cleanText,
  mapMarkRow,
  parseMessageItems,
  parseUnreadSummary,
  toInt,
} from "../parsers";
import {
  accountScope,
  getChapterRow,
  loadChapterFromR2,
  localMeta,
  pickBase,
} from "../shared";
import type { ToolInput } from "../../tools";
import {
  asArray,
  asRecord,
  dig,
  optRecord,
  type JsonRecord,
} from "../../protocol/json";
import { writeMeta, withActiveBinding } from "./shared";

type MarkRow = {
  seq: number;
  id: string;
  origin: "remote" | "local";
  kind: "highlight" | "bookmark" | "note";
  book_id: string;
  item_id: string;
  para_index: number | null;
  quote_text: string;
  note_text: string;
  tags_json: string;
  updated_at: number;
};

type MarkedBookRow = {
  book_id: string;
  title: string;
  last_mark_at?: number | undefined;
  author?: string | undefined;
  cover_url?: string | undefined;
  rh: number;
  rb: number;
  ln: number;
  lb: number;
};

type RemoteBook = {
  book_id: string;
  title: string;
  remote_highlights: number;
  remote_bookmarks: number;
};

function isPositiveInt64Id(v: unknown): boolean {
  if (typeof v !== "string" && typeof v !== "number") return false;
  const s = String(v);
  if (!/^[1-9]\d{0,18}$/.test(s)) return false;
  try {
    return BigInt(s) <= 9223372036854775807n;
  } catch {
    return false;
  }
}

async function readMarkPages(
  ctx: TomatoToolContext,
  view: "books" | "items",
  book_id?: string,
) {
  const trace: string[] = [];
  const list: JsonRecord[] = [];
  let offset = 0;
  for (let page = 0; page < 10; page++) {
    const r = await ctx.api.usr.marksRemote(view, {
      offset,
      limit: 100,
      ...(book_id ? { book_id } : {}),
    });
    trace.push(...r.trace);
    const json = asRecord(r.json);
    const d = asRecord(json.data);
    if (view === "books") {
      const rows = d?.personal_bookmark_data;
      if (Number(json.code ?? 0) !== 0 || !Array.isArray(rows))
        throw new TomatoError("REQUEST_FAILED", "Invalid marks page", {
          trace,
        });
      list.push(...asArray(rows).map(asRecord));
      const hasMore =
        d.has_more == null ? rows.length === 100 : Boolean(Number(d.has_more));
      if (!hasMore) return { list, trace };
      if (!rows.length) break;
      offset = list.length;
      continue;
    }
    const rows = d?.bookmark_data;
    if (
      (json.code !== 0 && json.code !== "0") ||
      !Array.isArray(rows) ||
      typeof d?.has_more !== "boolean"
    )
      throw new TomatoError("REQUEST_FAILED", "Invalid marks page", { trace });
    const marks = asArray(rows).map(asRecord);
    if (
      marks.some(
        (x) =>
          !isPositiveInt64Id(x?.bookmark_id) ||
          !/^\d{1,24}$/.test(String(x?.item_id ?? "")) ||
          (book_id !== undefined &&
            String(x?.book_id ?? "") !== String(book_id)),
      )
    )
      throw new TomatoError("REQUEST_FAILED", "Invalid marks row identity", {
        trace,
      });
    list.push(...marks);
    if (d.has_more === false) return { list, trace };
    if (!rows.length) break;
    const nextOffset =
      d.next_offset !== undefined && d.next_offset !== null
        ? toInt(d.next_offset, -1)
        : offset + rows.length;
    if (nextOffset <= offset) break;
    offset = nextOffset;
  }
  throw new TomatoError("REQUEST_FAILED", "Incomplete marks pagination", {
    trace,
  });
}

export async function handleListMarks(
  args: ToolInput<"list_marks">,
  ctx: TomatoToolContext,
) {
  const view = args.view ?? "items";
  const origin = args.origin ?? "all";
  const kind = args.kind ?? "all";
  const offset = args.offset ?? 0;
  const limit = args.limit ?? 30;
  let syncTrace: string[] = [];
  let degraded = false;
  let message: string | null = null;

  if (origin !== "local") {
    if (ctx.account?.connected) await isolateRemoteMarksBinding(ctx);
    try {
      if (view === "books") {
        const snap = await readWithSnapshot({
          db: ctx.db,
          lane: "user",
          accountScope: await accountScope(ctx),
          apiId: "API-144",
          tier: "F5",
          windowSec: FRESHNESS_SECONDS.tenMin,
          params: { view: "books" },
          forceRefresh: args.force_refresh ?? false,
          now: ctx.now(),
          nowFn: ctx.now,
          signal: ctx.signal,
          fetcher: async () => {
            const r = await readMarkPages(ctx, "books");
            const list = r.list;
            const books = list
              .map((row) => ({
                book_id: String(dig(row, "data", "book_id") ?? ""),
                title: cleanText(dig(row, "data", "book_name"), 200),
                remote_highlights: toInt(row?.underline_num, 0),
                remote_bookmarks: toInt(row?.bookmark_num, 0),
              }))
              .filter((x) => /^\d+$/.test(x.book_id));
            return {
              value: { books },
              meaningful: books.length > 0,
              trace: r.trace,
              lane: "user",
            };
          },
        });
        syncTrace = snap.meta.trace;
        const remoteBooks = snap.value.books ?? [];
        const merged = await mergeMarkedBooks(ctx, remoteBooks, origin);
        const page = merged.slice(offset, offset + limit);
        const hasMore = offset + page.length < merged.length;
        return {
          view,
          books: page,
          returned: page.length,
          has_more: hasMore,
          next_offset: hasMore ? offset + page.length : null,
          ...pickBase(snap.meta),
          _trace: syncTrace,
        };
      }
      const bookId = args.book_id;
      if (bookId) {
        const snap = await readWithSnapshot({
          db: ctx.db,
          lane: "user",
          accountScope: await accountScope(ctx),
          apiId: "API-145",
          entityId: bookId,
          tier: "F5",
          windowSec: FRESHNESS_SECONDS.tenMin,
          forceRefresh: args.force_refresh ?? false,
          params: { view: "items", book_id: bookId, pv: 2 },
          now: ctx.now(),
          nowFn: ctx.now,
          signal: ctx.signal,
          fetcher: async (signal) => {
            const r = await readMarkPages(ctx, "items", bookId);
            const list = r.list;
            if (signal.aborted)
              throw new TomatoError("INTERRUPTED", "Request cancelled");
            const now = ctx.now();
            await withActiveBinding(ctx, async () => {
              if (list.length)
                await upsertRemoteMarks(ctx.db, bookId, list, now);
              await reconcileRemoteMarks(ctx.db, bookId, list, now);
              await ctx.db
                .prepare(
                  "UPDATE tomato_app_state SET marks_fetched_at=? WHERE id=1",
                )
                .bind(now)
                .run();
            });
            return {
              value: { count: list.length },
              meaningful: true,
              trace: r.trace,
              lane: "user",
            };
          },
        });
        syncTrace = snap.meta.trace;
        if (snap.meta.stale && snap.meta.degraded) {
          degraded = true;
          message = snap.meta.message;
        }
      }
    } catch (e) {
      if (
        e instanceof TomatoError &&
        e.code === "INTERRUPTED" &&
        ctx.signal?.aborted
      )
        throw e;
      if (e instanceof TomatoError && e.code === "TOOL_NOT_ALLOWED") {
        if (origin === "remote") throw e;
        message = "未连接账号，仅展示本地标注。";
      } else if (origin === "remote") {
        degraded = true;
        message = "云端标注刷新失败，已返回本地副本。";
      } else {
        degraded = true;
        message = "云端标注刷新失败，已合并展示本地数据。";
      }
      syncTrace = e instanceof TomatoError ? (e.opts.trace ?? []) : [];
    }
  }

  if (view === "books") {
    const merged = await mergeMarkedBooks(ctx, [], origin);
    const page = merged.slice(offset, offset + limit);
    const hasMore = offset + page.length < merged.length;
    return {
      view,
      books: page,
      returned: page.length,
      has_more: hasMore,
      next_offset: hasMore ? offset + page.length : null,
      ...localMeta(ctx, {
        source: "local_d1",
        degraded,
        message,
      }),
      _trace: syncTrace,
    };
  }

  const originSql =
    origin === "all"
      ? "1=1"
      : origin === "remote"
        ? "origin = 'remote'"
        : "origin = 'local'";
  const kindSql = kind === "all" ? "1=1" : "kind = ?";
  const binds: (string | number)[] = [];
  if (kind !== "all") binds.push(kind);
  let extraWhere = "";
  if (args.book_id) {
    extraWhere = " AND book_id = ?";
    binds.push(args.book_id);
  }
  const remoteVisibility = !ctx.account || ctx.account.connected ? "1" : "0";
  const visibleOriginSql =
    origin === "local"
      ? "origin = 'local'"
      : origin === "remote"
        ? `origin = 'remote' AND ${remoteVisibility} = 1`
        : `(origin = 'local' OR (origin = 'remote' AND ${remoteVisibility} = 1))`;
  const whereClause = `${visibleOriginSql} AND ${kindSql} AND deleted_at IS NULL${extraWhere}`;
  const countRow = await ctx.db
    .prepare(`SELECT COUNT(*) AS n FROM tomato_marks WHERE ${whereClause}`)
    .bind(...binds)
    .first<{ n: number }>();
  const rows = await ctx.db
    .prepare(
      `SELECT * FROM tomato_marks WHERE ${whereClause} ORDER BY updated_at DESC LIMIT ? OFFSET ?`,
    )
    .bind(...binds, limit, offset)
    .all<MarkRow>();
  const items = rows.results.map(mapMarkRow);
  const total = countRow?.n ?? items.length;
  const hasMore = offset + items.length < total;

  return {
    view,
    items,
    returned: items.length,
    has_more: hasMore,
    next_offset: hasMore ? offset + items.length : null,
    ...localMeta(ctx, {
      source: "local_mixed",
      lane: syncTrace.length ? "mixed" : "local",
      degraded,
      message,
    }),
    _trace: syncTrace,
  };
}

async function isolateRemoteMarksBinding(ctx: TomatoToolContext) {
  const scope = await accountScope(ctx);
  const marker = `marks-binding:${scope}`;
  await withActiveBinding(ctx, async () => {
    const existing = await ctx.db
      .prepare("SELECT 1 AS present FROM tomato_snapshots WHERE cache_key = ?")
      .bind(marker)
      .first<{ present: number }>();
    if (existing) return;

    await ctx.db.batch([
      ctx.db.prepare(
        "DELETE FROM tomato_mark_fts WHERE rowid IN (SELECT seq FROM tomato_marks WHERE origin = 'remote')",
      ),
      ctx.db.prepare("DELETE FROM tomato_marks WHERE origin = 'remote'"),
      ctx.db
        .prepare(
          "INSERT INTO tomato_snapshots (cache_key,lane,account_scope,api_id,tier,entity_id,payload_json,fetched_at) VALUES (?, 'user', ?, 'MARKS-BINDING', 'F5', '', '{}', ?)",
        )
        .bind(marker, scope, ctx.now()),
    ]);
  });
}

async function mergeMarkedBooks(
  ctx: TomatoToolContext,
  remoteBooks: RemoteBook[],
  origin: string,
) {
  const rows = await ctx.db
    .prepare(
      `SELECT m.book_id, COALESCE(MAX(b.title), '') AS title,MAX(b.author) AS author,MAX(b.cover_url) AS cover_url,MAX(CASE WHEN ?='all' OR m.origin=? THEN m.updated_at END) AS last_mark_at,
         SUM(CASE WHEN m.origin='remote' AND m.kind='highlight' THEN 1 ELSE 0 END) AS rh,
         SUM(CASE WHEN m.origin='remote' AND m.kind='bookmark' THEN 1 ELSE 0 END) AS rb,
         SUM(CASE WHEN m.origin='local' AND m.kind='note' THEN 1 ELSE 0 END) AS ln,
         SUM(CASE WHEN m.origin='local' AND m.kind='bookmark' THEN 1 ELSE 0 END) AS lb
       FROM tomato_marks m LEFT JOIN tomato_books b ON b.book_id = m.book_id
       WHERE m.deleted_at IS NULL
         AND (m.origin = 'local' OR (? = 1 AND m.origin = 'remote'))
       GROUP BY m.book_id`,
    )
    .bind(origin, origin, !ctx.account || ctx.account.connected ? 1 : 0)
    .all<MarkedBookRow>();
  const map = new Map<string, MarkedBookRow>();
  for (const r of rows.results) map.set(String(r.book_id), r);
  const missing = remoteBooks
    .map((b) => b.book_id)
    .filter((id) => !map.has(id));
  if (missing.length) {
    const books = await selectByIds<
      Pick<MarkedBookRow, "book_id" | "title" | "author" | "cover_url">
    >(ctx.db, missing, {
      before:
        "SELECT book_id,title,author,cover_url FROM tomato_books WHERE book_id",
    });
    for (const b of books)
      map.set(b.book_id, { ...b, rh: 0, rb: 0, ln: 0, lb: 0 });
  }
  const remoteIds = new Set<string>();
  for (const b of remoteBooks) {
    remoteIds.add(String(b.book_id));
    const prev = map.get(String(b.book_id));
    map.set(String(b.book_id), {
      book_id: String(b.book_id),
      title: b.title || String(prev?.title ?? ""),
      author: prev?.author,
      cover_url: prev?.cover_url,
      last_mark_at: prev?.last_mark_at,
      rh: Math.max(Number(b.remote_highlights) || 0, Number(prev?.rh) || 0),
      rb: Math.max(Number(b.remote_bookmarks) || 0, Number(prev?.rb) || 0),
      ln: Number(prev?.ln) || 0,
      lb: Number(prev?.lb) || 0,
    });
  }
  return [...map.values()]
    .filter((r) => {
      const localN = Number(r.ln) + Number(r.lb);
      if (origin === "local") return localN > 0;
      if (origin === "remote")
        return remoteIds.size
          ? remoteIds.has(String(r.book_id))
          : Number(r.rh) > 0 || Number(r.rb) > 0;
      return true;
    })
    .sort((a, b) => String(a.book_id).localeCompare(String(b.book_id)))
    .map((b) => ({
      book_id: String(b.book_id),
      title: String(b.title ?? ""),
      author: b.author || undefined,
      cover_url: b.cover_url || undefined,
      last_mark_at: b.last_mark_at
        ? new Date(b.last_mark_at).toISOString()
        : undefined,
      remote_highlights: Number(b.rh) || 0,
      remote_bookmarks: Number(b.rb) || 0,
      local_notes: Number(b.ln) || 0,
      local_bookmarks: Number(b.lb) || 0,
    }));
}

export function remoteMarkLocalId(bookId: string, externalId: string): string {
  const pid = createHash("sha256")
    .update(`${bookId}:${externalId}`)
    .digest("hex")
    .slice(0, 32);
  return "r:" + pid;
}

async function upsertRemoteMarks(
  db: D1Database,
  bookId: string,
  list: JsonRecord[],
  now: number,
) {
  const stmts: D1PreparedStatement[] = [];
  for (const x of list) {
    const quote = cleanText(x?.para_content ?? x?.content ?? x?.text, 2000);
    const note = cleanText(
      x?.notes ?? x?.note ?? x?.note_text ?? x?.comment,
      500,
    );
    const modified = timestampMs(x.modify_time);
    const id = remoteMarkLocalId(bookId, String(x.bookmark_id));
    const kind =
      Number(x?.bookmark_form_type) === 3 ||
      (note && Number(x.bookmark_form_type) !== 2)
        ? "note"
        : Number(x?.bookmark_form_type) === 1
          ? "bookmark"
          : "highlight";
    const rawPara = x.para_index ?? dig(x, "line_pos", "start_para_index");
    const paraIdx =
      rawPara !== undefined &&
      rawPara !== null &&
      Number.isFinite(Number(rawPara))
        ? Number(rawPara)
        : null;
    stmts.push(
      db
        .prepare(
          `INSERT INTO tomato_marks (id, origin, kind, book_id, item_id, para_index, quote_text, note_text, tags_json, created_at, updated_at, deleted_at)
           VALUES (?, 'remote', ?, ?, ?, ?, ?, ?, '[]', ?, ?, NULL)
           ON CONFLICT(id) DO UPDATE SET kind=excluded.kind, item_id=excluded.item_id, quote_text=excluded.quote_text, note_text=excluded.note_text, para_index=excluded.para_index, created_at=MIN(tomato_marks.created_at,excluded.created_at), updated_at=COALESCE(?,CASE WHEN tomato_marks.note_text!=excluded.note_text OR tomato_marks.quote_text!=excluded.quote_text OR tomato_marks.kind!=excluded.kind OR tomato_marks.item_id!=excluded.item_id OR tomato_marks.para_index IS NOT excluded.para_index OR tomato_marks.deleted_at IS NOT NULL THEN excluded.updated_at ELSE tomato_marks.updated_at END), deleted_at=NULL RETURNING seq,quote_text,note_text`,
        )
        .bind(
          id,
          kind,
          bookId,
          String(x?.item_id ?? ""),
          paraIdx,
          quote,
          note,
          modified ?? now,
          modified ?? now,
          modified ?? null,
        ),
    );
  }
  const fts: D1PreparedStatement[] = [];
  for (let i = 0; i < stmts.length; i += 40) {
    const batches = await db.batch<{
      seq: number;
      quote_text: string;
      note_text: string;
    }>(stmts.slice(i, i + 40));
    for (const r of batches.flatMap((b) => b.results)) {
      fts.push(
        db.prepare("DELETE FROM tomato_mark_fts WHERE rowid = ?").bind(r.seq),
        db
          .prepare(
            "INSERT INTO tomato_mark_fts (rowid, quote_bi, note_bi, tags_bi) VALUES (?,?,?,?)",
          )
          .bind(
            r.seq,
            tokenizeForIndex(r.quote_text),
            tokenizeForIndex(r.note_text),
            "",
          ),
      );
    }
  }
  for (let i = 0; i < fts.length; i += 40) await db.batch(fts.slice(i, i + 40));
}

async function reconcileRemoteMarks(
  db: D1Database,
  bookId: string,
  list: JsonRecord[],
  now: number,
) {
  const incomingIds = new Set<string>();
  for (const x of list)
    incomingIds.add(remoteMarkLocalId(bookId, String(x.bookmark_id)));
  const existing = await db
    .prepare(
      "SELECT id, seq FROM tomato_marks WHERE origin = 'remote' AND book_id = ? AND deleted_at IS NULL",
    )
    .bind(bookId)
    .all<{ id: string; seq: number }>();
  const stmts: D1PreparedStatement[] = [];
  for (const row of existing.results) {
    if (incomingIds.has(row.id)) continue;
    stmts.push(
      db
        .prepare(
          "UPDATE tomato_marks SET deleted_at = ?, updated_at = ? WHERE id = ?",
        )
        .bind(now, now, row.id),
      db.prepare("DELETE FROM tomato_mark_fts WHERE rowid = ?").bind(row.seq),
    );
  }
  for (let i = 0; i < stmts.length; i += 40)
    await db.batch(stmts.slice(i, i + 40));
}

async function loadParagraphsForRemoteMark(
  ctx: TomatoToolContext,
  bookId: string,
  itemId: string,
): Promise<{
  paragraphs: { idx: number; text: string }[];
  version: string;
  trace: string[];
}> {
  const ch = await getChapterRow(ctx.db, itemId);
  if (ch?.book_id && String(ch.book_id) !== bookId)
    throw new TomatoInputError("章节不属于指定 book_id，请核对书籍与章节编号");

  let expectedVersion = ch?.upstream_version ? String(ch.upstream_version) : "";
  if (!ch) {
    const info = await ctx.api.pub.itemInfo([itemId], bookId);
    const infoRow = asRecord(asArray(info.data)[0]);
    if (!infoRow?.book_id || String(infoRow.book_id) !== bookId)
      throw new TomatoInputError(
        "无法确认章节归属指定 book_id，拒绝创建远端标注",
      );
    if (infoRow.version) expectedVersion = String(infoRow.version);
  }

  const versionChanged = Boolean(
    ch?.active_r2_key &&
    ch.upstream_version &&
    ch.body_source_version !== ch.upstream_version,
  );
  if (ch?.active_r2_key && !versionChanged) {
    const body = await loadChapterFromR2(ctx, ch);
    if (body?.paragraphs?.length) {
      const version = String(
        ch.body_source_version ||
          ch.upstream_version ||
          body.upstream_version ||
          expectedVersion,
      );
      if (!version)
        throw new TomatoError(
          "REQUEST_FAILED",
          "Chapter version unknown; refusing remote mark",
          { retryable: false },
        );
      return { paragraphs: body.paragraphs, version, trace: [] };
    }
  }

  const r = await ctx.api.pub.readChapter(bookId, itemId);
  if (
    expectedVersion &&
    r.upstreamVersion &&
    String(r.upstreamVersion) !== expectedVersion
  )
    throw new TomatoError(
      "REQUEST_FAILED",
      "Chapter version mismatch after refresh; refusing remote mark",
      { retryable: false, trace: r.trace },
    );
  const bodyVersion = String(r.upstreamVersion || expectedVersion || "");
  if (!bodyVersion)
    throw new TomatoError(
      "REQUEST_FAILED",
      "Chapter version unknown; refusing remote mark",
      { retryable: false, trace: r.trace },
    );
  await saveChapterBody(ctx.db, ctx.library, {
    bookId,
    itemId,
    title: ch?.title ? String(ch.title) : r.title,
    upstreamVersion: bodyVersion,
    sourceRoute: r.route,
    parsed: r.parsed,
    now: ctx.now(),
  });
  return {
    paragraphs: r.parsed.paragraphs,
    version: bodyVersion,
    trace: r.trace,
  };
}

export async function handleRemotePutMark(
  args: ToolInput<"put_mark">,
  ctx: TomatoToolContext,
) {
  const action = args.action;
  if (ctx.account) await isolateRemoteMarksBinding(ctx);
  if (action === "delete") {
    if (!args.mark_id) throw new TomatoInputError("删除远端标注需填写 mark_id");
    const local = await ctx.db
      .prepare("SELECT * FROM tomato_marks WHERE id = ?")
      .bind(args.mark_id)
      .first<MarkRow>();
    if (!local || local.origin !== "remote")
      throw new TomatoInputError(
        '未找到该远端标注镜像，请先用 list_marks(view="items", origin="remote") 查询后再删除',
      );
    const bookId = String(local.book_id);
    const now = ctx.now();
    const remote = await readMarkPages(ctx, "items", bookId);
    const match = remote.list.find((row) => {
      if (!isPositiveInt64Id(row.bookmark_id)) return false;
      const ext = String(row.bookmark_id);
      if (remoteMarkLocalId(bookId, ext) !== args.mark_id) return false;
      if (String(row.book_id ?? "") !== bookId) return false;
      const rowItem = String(row.item_id ?? "");
      return rowItem !== "" && rowItem === String(local.item_id ?? "");
    });
    if (!match)
      throw new TomatoInputError(
        '云端未找到与编号、书籍、章节完全匹配的远端标注，本地镜像已保留；请先用 list_marks(view="items", origin="remote", force_refresh=true) 强刷核对',
      );

    const bookmarkId = String(match.bookmark_id);
    const delR = await ctx.api.usr.marksRemote("delete", {
      bookmark_ids: [bookmarkId],
    });
    const trace = [...remote.trace, ...delR.trace];
    const dcRaw = dig(delR.json, "data", "del_count");
    const dc = Number(dcRaw);
    if (
      dcRaw === undefined ||
      dcRaw === null ||
      dcRaw === "" ||
      !Number.isInteger(dc) ||
      dc !== 1
    )
      throw new TomatoError(
        "REQUEST_FAILED",
        "Remote mark delete count unconfirmed; local mirror kept",
        { retryable: false, trace },
      );
    await withActiveBinding(ctx, async () => {
      await ctx.db.batch([
        ctx.db
          .prepare(
            "UPDATE tomato_marks SET deleted_at = ?, updated_at = ? WHERE id = ?",
          )
          .bind(now, now, String(args.mark_id)),
        ctx.db
          .prepare("DELETE FROM tomato_mark_fts WHERE rowid = ?")
          .bind(Number(local.seq)),
      ]);
    });
    return {
      action,
      mark_id: String(args.mark_id),
      deleted: true,
      ...writeMeta(ctx),
      _trace: trace,
    };
  }

  if (action !== "upsert")
    throw new TomatoInputError("远端标注仅支持 upsert 或 delete");
  if (args.mark_id)
    throw new TomatoInputError(
      "远端标注仅支持新建，不支持按编号覆盖；如需修改请先删除再新建",
    );
  if (Array.isArray(args.tags) && args.tags.length)
    throw new TomatoInputError("远端标注不支持 tags 标签，请去掉 tags 后重试");

  const kind = String(args.kind ?? "note");
  const noteText = String(args.note_text ?? "").trim();
  const quoteText = String(args.quote_text ?? "").trim();
  if (kind === "note") {
    if (!noteText) throw new TomatoInputError("远端笔记需填写非空 note_text");
    if (Array.from(noteText).length > 500)
      throw new TomatoInputError("远端笔记内容过长，请精简至 500 字以内");
  } else if (noteText) {
    throw new TomatoInputError(
      "note_text 仅用于 kind 为 note 的远端笔记，划线与书签请勿携带",
    );
  }
  if (Array.from(quoteText).length > 2000)
    throw new TomatoInputError("摘录原文过长");

  let itemId = args.item_id ? String(args.item_id) : "";
  let bookId = args.book_id ? String(args.book_id) : "";
  if (itemId && !bookId) {
    const ch = await getChapterRow(ctx.db, itemId);
    if (ch?.book_id) bookId = String(ch.book_id);
  }
  if (!bookId || !itemId)
    throw new TomatoInputError("远端新建标注需同时提供 book_id 和 item_id");

  const loaded = await loadParagraphsForRemoteMark(ctx, bookId, itemId);
  let target: { idx: number; text: string } | undefined;
  if (args.para_index !== undefined) {
    target = loaded.paragraphs.find((p) => p.idx === Number(args.para_index));
    if (!target)
      throw new TomatoInputError(
        "para_index 不在该章正文中，请先用 get_chapter 核对段落号",
      );
  } else if (quoteText) {
    const hits = loaded.paragraphs.filter((p) => p.text.includes(quoteText));
    if (!hits[0])
      throw new TomatoInputError("quote_text 未在该章正文中匹配到原文");
    if (hits.length > 1)
      throw new TomatoInputError(
        "quote_text 命中多个段落，请补充 para_index 消歧",
      );
    target = hits[0];
  } else {
    throw new TomatoInputError("远端新建标注需填写 para_index 或 quote_text");
  }

  const runes = Array.from(target.text);
  let paraContent = "";
  let startWord = 0;
  let endWord = 0;
  if (quoteText) {
    const uIdx = target.text.indexOf(quoteText);
    if (uIdx < 0)
      throw new TomatoInputError(
        "quote_text 不在指定 para_index 段落正文中，请核对原文",
      );
    startWord = Array.from(target.text.slice(0, uIdx)).length;
    paraContent = quoteText;
    endWord = startWord + Array.from(quoteText).length;
  } else {
    if (!runes.length)
      throw new TomatoInputError("目标段落为空，无法创建远端标注");
    paraContent = runes.slice(0, 30).join("");
    startWord = 0;
    endWord = Array.from(paraContent).length;
  }

  const pIdx = target.idx;
  const formMap: Record<string, number> = {
    bookmark: 1,
    highlight: 2,
    note: 3,
  };
  const entry = {
    ...(kind === "note" ? { notes: noteText } : {}),
    book_id: bookId,
    item_id: itemId,
    bookmark_id: 0,
    hot_line_id: 0,
    bookmark_type: 1,
    bookmark_form_type: formMap[kind] ?? 2,
    line_type: 0,
    is_public: false,
    item_version: loaded.version,
    modify_time: ctx.now(),
    para_content: paraContent,
    line_pos: {
      start_para_index: pIdx,
      end_para_index: pIdx,
      start_word_pos: startWord,
      end_word_pos: endWord,
      start_media_index: 0,
      end_media_index: 0,
    },
    position_info_v2: {
      start_container_index: pIdx,
      start_element_index: 0,
      start_element_offset: startWord,
      end_container_index: pIdx,
      end_element_index: 0,
      end_element_offset: endWord,
      order_info_v2: {
        start_element_order: pIdx + 1,
        end_element_order: pIdx + 1,
      },
    },
  };

  const addR = await ctx.api.usr.marksRemote("add", {
    entries: [entry],
  });
  const echo = optRecord(asArray(dig(addR.json, "data", "bookmark_data"))[0]);

  const bookmarkId =
    echo?.bookmark_id !== undefined && echo?.bookmark_id !== null
      ? String(echo.bookmark_id)
      : "";
  if (
    !echo ||
    !isPositiveInt64Id(echo.bookmark_id) ||
    (echo.book_id !== undefined && String(echo.book_id) !== bookId)
  )
    throw new TomatoError(
      "REQUEST_FAILED",
      "Remote mark write result unconfirmed; verify remote marks before retry",
      { retryable: false, trace: addR.trace },
    );

  const now = ctx.now();
  await withActiveBinding(ctx, async () => {
    await upsertRemoteMarks(ctx.db, bookId, [echo], now);
  });
  const markId = remoteMarkLocalId(bookId, bookmarkId);
  const full = await ctx.db
    .prepare("SELECT * FROM tomato_marks WHERE id = ?")
    .bind(markId)
    .first<MarkRow>();
  return {
    action,
    mark_id: markId,
    deleted: false,
    ...(full ? { mark: mapMarkRow(full) } : {}),
    ...writeMeta(ctx),
    _trace: [...loaded.trace, ...addR.trace],
  };
}

export async function handleListMessages(
  args: ToolInput<"list_messages">,
  ctx: TomatoToolContext,
) {
  const view = String(args.view ?? "summary");
  const limit = args.limit ?? 20;
  if (view === "summary") {
    const r = await ctx.api.usr.messages("summary", {
      force_refresh: Boolean(args.force_refresh),
    });
    return {
      view,
      unread: parseUnreadSummary(asRecord(r.json)),
      returned: 0,
      has_more: false,
      next_cursor: null,
      ...writeMeta(ctx),
      _trace: r.trace,
    };
  }
  if (view === "notifications") {
    const rawCursor = String(args.cursor ?? "");
    const inputOffset = /^\d+$/.test(rawCursor)
      ? Math.min(100000, Number(rawCursor))
      : 0;
    const r = await ctx.api.usr.messages("notifications", {
      offset: inputOffset,
      limit,
    });
    const parsed = parseMessageItems("notifications", asRecord(r.json));
    const nextOffset = inputOffset + parsed.items.length;
    const nextCursor =
      parsed.rawHasMore && parsed.items.length > 0 ? String(nextOffset) : null;
    return {
      view,
      items: parsed.items,
      returned: parsed.items.length,
      has_more: nextCursor !== null,
      next_cursor: nextCursor,
      ...writeMeta(ctx),
      _trace: r.trace,
    };
  }
  if (view === "comments" || view === "topics" || view === "likes") {
    const inputCursor = String(args.cursor ?? "");
    const r = await ctx.api.usr.messages(view, {
      cursor: inputCursor,
      limit,
    });
    const parsed = parseMessageItems(view, asRecord(r.json));
    const nextCursor =
      parsed.rawHasMore &&
      parsed.items.length > 0 &&
      parsed.nextRawCursor &&
      parsed.nextRawCursor !== inputCursor
        ? parsed.nextRawCursor
        : null;
    return {
      view,
      items: parsed.items,
      returned: parsed.items.length,
      has_more: nextCursor !== null,
      next_cursor: nextCursor,
      ...writeMeta(ctx),
      _trace: r.trace,
    };
  }
  throw new TomatoInputError("list_messages 不支持该视图");
}
