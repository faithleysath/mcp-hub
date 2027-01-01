import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { it } from "vitest";
import { fixture } from "./db";
import { migrations } from "../migrations";
import { sqliteD1 } from "../support/d1";
import { barrier, modelCheck } from "../support/model-check";
import {
  tomatoAccounts,
  userSessionPorts,
} from "../../gateway/adapters/tomato-account";
import { TomatoError } from "../../servers/tomato-novel/errors";
import type { TomatoToolContext } from "../../servers/tomato-novel/ports";
import { handleListShelf } from "../../servers/tomato-novel/tools/user/shelf";
import { handleGetProgress } from "../../servers/tomato-novel/tools/user/progress";
import {
  accountScope,
  bindingStart,
} from "../../servers/tomato-novel/tools/shared";
import { handleGetDirectory } from "../../servers/tomato-novel/tools/public/book-chapter";
import { syncDirectoryRows } from "../../servers/tomato-novel/storage/library-store";
import {
  readWithSnapshot,
  runSingleflight,
} from "../../servers/tomato-novel/freshness/coordinator";
const actions = [
  "fill",
  "empty",
  "clear",
  "broken",
  "rebind",
  "version",
  "md5",
  "move",
  "fallback",
  "partial",
  "all",
] as const;
type Action = (typeof actions)[number];
async function bounded<T>(task: Promise<T>, label: string) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      task,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Error(label)), 120);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
async function flight(db: D1Database, all: boolean) {
  const gate = barrier(),
    a = new AbortController(),
    b = new AbortController();
  let calls = 0,
    signal!: AbortSignal;
  const fetch = async (s: AbortSignal) => {
    calls++;
    signal = s;
    await gate.wait();
    return 1;
  };
  const one = runSingleflight(db, "race", fetch, a.signal);
  const two = runSingleflight(db, "race", fetch, b.signal);
  await gate.entered;
  a.abort();
  await assert.rejects(one, { code: "INTERRUPTED" });
  assert.equal(signal.aborted, false, "partial cancellation aborted upstream");
  assert.equal(calls, 1);
  if (all) {
    b.abort();
    await assert.rejects(two, { code: "INTERRUPTED" });
    assert(signal.aborted, "last waiter did not abort upstream");
  }
  const replacement = barrier();
  const next = runSingleflight(db, "race", async () => {
    await replacement.wait();
    return 2;
  });
  try {
    if (all) {
      await bounded(replacement.entered, "replacement did not start");
      gate.release();
      // Drain the cancelled flight's promise chain including its finally handler.
      await new Promise<void>((resolve) => setImmediate(resolve));
      const joined = runSingleflight(db, "race", async () => 3);
      replacement.release();
      assert.equal(await joined, 2, "old cleanup removed replacement flight");
    } else {
      gate.release();
      assert.equal(await two, 1);
    }
  } finally {
    gate.release();
    replacement.release();
    await Promise.allSettled([next]);
  }
  assert.equal(await next, all ? 2 : 1, "flight table lifetime");
  assert.equal(await runSingleflight(db, "race", async () => 3), 3);
}
const first = "9007199254740993",
  second = "9007199254740994",
  chapter = "9100000000000002";
const ids = ["9100000000000001", chapter, "9100000000000003"];
function setup() {
  const main = fixture(),
    sql = new DatabaseSync(":memory:");
  sql.exec(migrations("TOMATO_DB").join("\n"));
  const db = sqliteD1(sql);
  const accounts = tomatoAccounts({
    DB: main.DB,
    CREDENTIAL_ENC_KEY: Buffer.alloc(32, 3).toString("base64"),
  } as never);
  let epoch = 0,
    now = 1700000000000,
    since = now,
    expected: string[] = [],
    revision = 0;
  let ctx: TomatoToolContext;
  const book = () => String(8000000000000000 + epoch);
  async function bind() {
    epoch++;
    since = ++now;
    assert(
      await accounts.connectCookie(async () => ({
        account_id: String(epoch),
        display_name: null,
        credentials: { sessionid: "synthetic-" + epoch },
      })),
    );
    const binding = await accounts.binding();
    assert.equal(binding.epoch, epoch);
    ctx = {
      db,
      account: { ...binding.account, connected_at: since },
      accountScope: "epoch:" + binding.epoch,
      signal: new AbortController().signal,
      now: () => now,
      library: {} as never,
      api: {} as never,
      wakeArchive: async () => {},
      async withActiveBinding(write) {
        if ((await accounts.binding()).epoch !== binding.epoch)
          throw new TomatoError("TOOL_NOT_ALLOWED", "changed");
        await write();
      },
    };
    expected = [];
  }
  const shelf = (
    context: TomatoToolContext,
    data: unknown,
    force: boolean,
    gate?: ReturnType<typeof barrier>,
  ) =>
    handleListShelf(
      { enrich: false, force_refresh: force },
      {
        ...context,
        api: {
          usr: {
            shelfList: async () => {
              if (gate) await gate.wait();
              return { json: { code: 0, data }, trace: [] };
            },
          },
        } as never,
      },
    );
  const payload = (books: string[]) => ({
    book_shelf_info_all: books.map((book_id) => ({ book_id })),
  });
  const snapshot = async (
    context: TomatoToolContext,
    value: number,
    gate?: ReturnType<typeof barrier>,
  ) =>
    (
      await readWithSnapshot({
        db,
        lane: "user",
        accountScope: await accountScope(context),
        apiId: "API-133",
        tier: "F5",
        params: {},
        windowSec: 600,
        now,
        forceRefresh: !!gate,
        fetcher: async () => {
          if (gate) await gate.wait();
          return { value: { epoch: value }, meaningful: true };
        },
      })
    ).value.epoch;
  async function rebind() {
    const old = ctx,
      prior = epoch,
      session = userSessionPorts(accounts, epoch);
    await session.getUserSession();
    await shelf(ctx, payload([book()]), true);
    sql
      .prepare(
        "INSERT OR REPLACE INTO tomato_progress(book_id,item_id,read_timestamp_ms,source,synced_at) VALUES(?,?,?,'upstream',?)",
      )
      .run(book(), chapter, now, now);
    const a = barrier(),
      b = barrier();
    const late = shelf(old, payload([book()]), true, a);
    const stale = snapshot(old, prior, b);
    const freshShelf = barrier(),
      freshSnapshot = barrier();
    const pending: Promise<unknown>[] = [late, stale];
    try {
      await bounded(
        Promise.all([a.entered, b.entered]),
        "old epoch did not start",
      );
      await bind();
      expected = [book()];
      const current = shelf(ctx, payload(expected), true, freshShelf);
      const currentSnapshot = snapshot(ctx, epoch, freshSnapshot);
      pending.push(current, currentSnapshot);
      await bounded(
        Promise.all([freshShelf.entered, freshSnapshot.entered]),
        "new epoch joined old flight",
      );
      freshShelf.release();
      freshSnapshot.release();
      const [, value] = await bounded(
        Promise.all([current, currentSnapshot]),
        "new epoch did not complete",
      );
      assert.equal(value, epoch);
    } finally {
      a.release();
      b.release();
      freshShelf.release();
      freshSnapshot.release();
      await bounded(
        Promise.allSettled(pending),
        "epoch teardown did not settle",
      );
    }
    await assert.rejects(late, { code: "TOOL_NOT_ALLOWED" });
    await stale;
    await session.applyUserSetCookies(["stale=1"], prior);
    await session.markUserExpired(prior);
    assert.equal(await snapshot(ctx, -1), epoch, "late snapshot crossed epoch");
    sql
      .prepare("UPDATE tomato_app_state SET progress_fetched_at=? WHERE id=1")
      .run(now);
    const progress = await handleGetProgress({}, ctx);
    assert.deepEqual(
      "items" in progress && progress.items,
      [],
      "old progress crossed epoch",
    );
  }
  const sync = (
    bookId: string,
    items: string[],
    version: string,
    md5: string,
  ) =>
    syncDirectoryRows(
      db,
      bookId,
      items.map((item_id, order) => ({
        item_id,
        order,
        title: "章节",
        volume_name: "",
        version,
        content_md5: md5,
      })),
      String(++revision),
      now,
    );
  async function directory(op: Action) {
    const version = String(revision + 1);
    await sync(first, ids, version, "a");
    let fetches = 0;
    const summaries = (
      book_id: string,
      summary: string,
      gate?: ReturnType<typeof barrier>,
    ) =>
      handleGetDirectory(
        {
          mode: "summaries",
          book_id,
          item_ids: [chapter],
          force_refresh: !!gate,
        },
        {
          ...ctx,
          api: {
            pub: {
              summaries: async () => {
                fetches++;
                if (gate) await gate.wait();
                return { data: [{ item_id: chapter, summary }], trace: [] };
              },
            },
          } as never,
        },
      );
    await summaries(first, "旧");
    await summaries(first, "不应取");
    assert.equal(fetches, 1, "summary was not reused");
    const gate = barrier();
    const late = summaries(first, "迟到", gate);
    await gate.entered;
    const moved = op === "move",
      book_id = moved ? second : first;
    await sync(
      book_id,
      moved ? [chapter] : ids,
      op === "version"
        ? version + "x"
        : op === "fallback"
          ? "fallback-1-2"
          : version,
      op === "md5" ? "b" : op === "fallback" ? "" : "a",
    );
    gate.release();
    await late;
    const result = await summaries(book_id, "新");
    assert.equal(
      (result.chapters[0] as { summary: string }).summary,
      "新",
      "stale summary survived",
    );
    await summaries(book_id, "再取");
    assert.equal(fetches, op === "fallback" ? 4 : 3, "wrong summary lifetime");
    const members = moved ? ids.filter((id) => id !== chapter) : ids;
    const page: string[] = [];
    for (let offset = 0; offset <= members.length; offset++) {
      const toc = await handleGetDirectory(
        { mode: "toc", book_id: first, offset, limit: 1 },
        ctx,
      );
      assert.equal(
        "total_chapters" in toc && toc.total_chapters,
        members.length,
        "toc count",
      );
      page.push(...toc.chapters.map((x) => String(x.item_id)));
    }
    assert.deepEqual(page, members, "toc pagination");
  }
  async function step(op: Action) {
    if (!epoch) await bind();
    if (op === "rebind") await rebind();
    else if (op === "partial" || op === "all") await flight(db, op === "all");
    else if (["fill", "empty", "clear", "broken"].includes(op)) {
      now += 120001;
      const incoming = op === "fill" ? [book()] : [];
      const call = shelf(
        ctx,
        op === "broken" ? {} : payload(incoming),
        op !== "empty",
      );
      if (op === "broken" && !expected.length)
        await assert.rejects(call, { code: "REQUEST_FAILED" });
      else await call;
      if (op === "fill" || op === "clear") expected = incoming;
    } else await directory(op);
    assert.equal(bindingStart(ctx), since);
    assert.equal(await accountScope(ctx), "epoch:" + epoch);
    assert.deepEqual(
      (await accounts.current())?.credentials,
      { sessionid: "synthetic-" + epoch },
      "session changed",
    );
    const actual = sql
      .prepare(
        "SELECT book_id FROM tomato_shelf WHERE in_shelf=1 AND synced_at>=?",
      )
      .all(since);
    assert.deepEqual(
      actual.map((x) => x.book_id),
      expected,
      "shelf membership",
    );
    if (expected.length) {
      const page = await shelf(ctx, payload([]), false);
      assert.deepEqual(
        page.items.map((x) => x.book_id),
        expected,
        "visible shelf",
      );
    }
  }
  return {
    step,
    close() {
      sql.close();
      main.db.close();
    },
  };
}
it("models shelf, account, summary and waiter interleavings", async () => {
  await modelCheck<Action>(
    "tomato-cache-epoch-model",
    [
      "fill",
      "empty",
      "broken",
      "clear",
      "rebind",
      "version",
      "md5",
      "move",
      "fallback",
      "partial",
      "all",
    ],
    (pick) => actions[pick(actions.length)]!,
    setup,
  );
});
