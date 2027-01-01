import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { it } from "vitest";
import { migrations } from "../migrations";
import { sqliteD1 } from "../support/d1";
import { modelCheck } from "../support/model-check";
import { musicCache } from "../../servers/netease-music/storage/cache";
import { snapshotStore } from "../../servers/netease-music/storage/snapshots";
import { stateStore } from "../../servers/netease-music/storage/state";
import { tracks } from "../../servers/netease-music/tools/playlist";

const actions = [
  "race_fill",
  "race_invalidate",
  "card_monotonic",
  "rebind_isolation",
  "ttl_placeholder",
  "ttl_tracks",
  "snapshot_deadline",
  "snapshot_undo_once",
  "playlist_changed",
] as const;
type Action = (typeof actions)[number];

const idA = "9007199254740993";
const idB = "9007199254740994";
const idC = "9007199254740995";

function withClock<T>(nowFn: () => number, fn: () => Promise<T>) {
  const real = Date.now;
  Date.now = nowFn;
  return fn().finally(() => {
    Date.now = real;
  });
}

function setup() {
  const sql = new DatabaseSync(":memory:");
  sql.exec(migrations("NETEASE_DB").join("\n"));
  const db = sqliteD1(sql);
  const state = stateStore(db);
  const anon = musicCache(db, { lane: "anon", binding_epoch: 0 });
  let epoch = 1;
  let seq = 0;
  let ready = false;
  async function ensureDevice() {
    if (ready) return;
    await state.device();
    ready = true;
  }

  async function raceFill() {
    const cache = musicCache(db, { lane: "user", binding_epoch: epoch });
    const res = `playlist:race-${++seq}`;
    const a = await cache.lookup(res, "tracks", "");
    assert.equal(a.hit, false);
    const b = await cache.lookup(res, "tracks", "");
    assert.equal(b.hit, false);
    const bWon = await b.fill([{ id: idB, added_at: 2 }]);
    assert.equal(bWon, true, "second claimant must win fill");
    const aWon = await a.fill([{ id: idA, added_at: 1 }]);
    assert.equal(aWon, false, "late fill A must not overwrite B");
    const check = await cache.lookup(res, "tracks", "");
    assert.equal(check.hit, true);
    assert.deepEqual(
      check.value.map((x) => x.id),
      [idB],
      "cache kept B value",
    );
  }

  async function raceInvalidate() {
    const cache = musicCache(db, { lane: "user", binding_epoch: epoch });
    const res = `playlist:inv-${++seq}`;
    const a = await cache.lookup(res, "tracks", "");
    assert.equal(a.hit, false);
    await cache.invalidate(res);
    const won = await a.fill([{ id: idA, added_at: 1 }]);
    assert.equal(won, false, "late fill after invalidate must fail");
    const after = await cache.lookup(res, "tracks", "");
    assert.equal(after.hit, false, "invalidated resource stayed absent");
  }

  async function cardMonotonic() {
    const cache = musicCache(db, { lane: "anon", binding_epoch: 0 });
    const base = Date.now();
    await withClock(
      () => base + 200,
      () => cache.storeCards([{ id: idA, name: "new" }]),
    );
    await withClock(
      () => base + 100,
      () => cache.storeCards([{ id: idA, name: "old" }]),
    );
    const got = await withClock(
      () => base + 300,
      () => cache.cards([idA]),
    );
    assert.equal(got.length, 1);
    assert.equal(got[0]!.item.name, "new", "older card overwrote newer card");
  }

  async function rebindIsolation() {
    await ensureDevice();
    const oldEpoch = epoch;
    const oldCache = musicCache(db, { lane: "user", binding_epoch: oldEpoch });
    const oldSnaps = snapshotStore(db, oldEpoch);
    const res = `playlist:ep-${++seq}`;
    const pid = String(7100000000000000 + seq);
    const u = await oldCache.lookup(res, "tracks", "");
    assert.equal(u.hit, false);
    assert.equal(await u.fill([{ id: idA, added_at: 1 }]), true);
    const g = await anon.lookup(res, "tracks", "");
    assert.equal(g.hit, false);
    assert.equal(await g.fill([{ id: idC, added_at: 3 }]), true);
    const sid = await oldSnaps.prepare(pid, "add", [idA], [idB, idA]);
    assert.equal(
      await oldSnaps.confirm(pid, sid, [idB, idA], Date.now() + 10_000),
      true,
    );
    await state.project(oldEpoch, 11, pid);

    epoch++;
    const nextCache = musicCache(db, { lane: "user", binding_epoch: epoch });
    const nextSnaps = snapshotStore(db, epoch);
    const crossUser = await nextCache.lookup(res, "tracks", "");
    assert.equal(crossUser.hit, false, "new epoch read old epoch cache");
    const anonCheck = await anon.lookup(res, "tracks", "");
    assert.equal(anonCheck.hit, true);
    assert.deepEqual(
      anonCheck.value.map((x) => x.id),
      [idC],
      "anon epoch=0 polluted by user cache",
    );
    assert.equal(
      (await nextSnaps.list()).some((s) => s.snapshot_id === sid),
      false,
      "new epoch saw old epoch snapshot",
    );
    assert.equal(
      await state.summary(epoch),
      null,
      "new epoch saw old epoch app state",
    );
    assert.equal((await state.summary(oldEpoch))?.liked_playlist_id, pid);
  }

  async function ttlPlaceholder() {
    const cache = musicCache(db, { lane: "user", binding_epoch: epoch });
    const base = Date.now();
    for (const [offset, expected] of [
      [59_999, true],
      [60_000, false],
      [60_001, false],
    ] as const) {
      const res = `playlist:ph-${++seq}`;
      const miss = await withClock(
        () => base,
        () => cache.lookup(res, "tracks", ""),
      );
      assert.equal(miss.hit, false);
      const ok = await withClock(
        () => base + offset,
        () => miss.fill([{ id: idA, added_at: 1 }]),
      );
      assert.equal(ok, expected, `placeholder fill at +${offset}ms`);
      if (!expected) {
        const reclaim = await withClock(
          () => base + offset,
          () => cache.lookup(res, "tracks", ""),
        );
        assert.equal(reclaim.hit, false);
        assert.equal(
          await withClock(
            () => base + offset,
            () => reclaim.fill([{ id: idB, added_at: 2 }]),
          ),
          true,
          `reclaimed placeholder at +${offset}ms`,
        );
      }
    }
  }

  async function ttlTracks() {
    const cache = musicCache(db, { lane: "user", binding_epoch: epoch });
    const base = Date.now();
    const res = `playlist:ttl-${++seq}`;
    const miss = await withClock(
      () => base,
      () => cache.lookup(res, "tracks", ""),
    );
    assert.equal(miss.hit, false);
    assert.equal(
      await withClock(
        () => base,
        () => miss.fill([{ id: idA, added_at: 1 }]),
      ),
      true,
    );
    for (const [offset, expected] of [
      [299_999, true],
      [300_000, false],
      [300_001, false],
    ] as const) {
      const got = await withClock(
        () => base + offset,
        () => cache.lookup(res, "tracks", ""),
      );
      assert.equal(got.hit, expected, `tracks hit at +${offset}ms`);
    }
  }

  async function snapshotDeadline() {
    const snaps = snapshotStore(db, epoch);
    const pid = String(7200000000000000 + ++seq);
    const sid = await snaps.prepare(pid, "add", [idA], [idB, idA]);
    const expired = Date.now() - 500;
    const live = Date.now() + 10_000;
    assert.equal(
      await snaps.confirm(pid, sid, [idB, idA], expired),
      false,
      "confirm succeeded past deadline",
    );
    assert.equal((await snaps.pending(pid))?.snapshot_id, sid);
    await snaps.discard(pid, expired);
    assert.equal(
      (await snaps.pending(pid))?.snapshot_id,
      sid,
      "discard deleted past deadline",
    );
    assert.equal(await snaps.confirm(pid, sid, [idB, idA], live), true);
    assert.equal(await snaps.pending(pid), null);
  }

  async function snapshotUndoOnce() {
    const snaps = snapshotStore(db, epoch);
    const pid = String(7300000000000000 + ++seq);
    const sid = await snaps.prepare(pid, "add", [idA], [idB, idA]);
    assert.equal(
      await snaps.confirm(pid, sid, [idB, idA], Date.now() + 10_000),
      true,
    );
    await assert.rejects(
      () => snaps.undo(pid, sid, [idA, idC]),
      { code: "SNAPSHOT_CONFLICT" },
      "fingerprint mismatch must fail",
    );
    const plan = await snaps.undo(pid, sid, [idB, idA]);
    const undoId = await plan.prepare();
    assert.equal(
      await snaps.confirm(pid, undoId, plan.target, Date.now() + 10_000),
      true,
    );
    await assert.rejects(
      () => snaps.undo(pid, sid, [idB, idA]),
      { code: "SNAPSHOT_CONFLICT" },
      "consumed snapshot cannot be undone twice",
    );
  }

  async function playlistChanged() {
    const cache = musicCache(db, { lane: "anon", binding_epoch: 0 });
    const pid = String(7400000000000000 + ++seq);
    let current = [idA, idB];
    const ctx = {
      anon: {
        request: async (endpoint: string, input: { c?: string }) =>
          endpoint === "playlist"
            ? {
                code: 200,
                playlist: {
                  id: pid,
                  trackCount: current.length,
                  trackIds: current.map((id) => ({ id, at: 1 })),
                },
              }
            : {
                code: 200,
                songs: (
                  JSON.parse(input.c ?? "[]") as Array<{ id: string }>
                ).map(({ id }) => ({ id, name: "song" })),
              },
      },
      publicCache: cache,
      signal: new AbortController().signal,
    };
    const first = await tracks(ctx as never, {
      view: "tracks",
      playlist_id: pid,
    });
    const expectedVer = createHash("sha256")
      .update(JSON.stringify(current.map((id) => ({ id, added_at: 1 }))))
      .digest("hex");
    assert.equal(first.version, expectedVer);
    const same = await tracks(ctx as never, {
      view: "tracks",
      playlist_id: pid,
      version: expectedVer,
    });
    assert.equal(same.version, expectedVer);
    current = [idB, idA];
    await cache.invalidate("playlist:" + pid);
    await assert.rejects(
      () =>
        tracks(ctx as never, {
          view: "tracks",
          playlist_id: pid,
          version: expectedVer,
        }),
      { code: "PLAYLIST_CHANGED" },
    );
  }

  async function step(op: Action) {
    switch (op) {
      case "race_fill":
        return raceFill();
      case "race_invalidate":
        return raceInvalidate();
      case "card_monotonic":
        return cardMonotonic();
      case "rebind_isolation":
        return rebindIsolation();
      case "ttl_placeholder":
        return ttlPlaceholder();
      case "ttl_tracks":
        return ttlTracks();
      case "snapshot_deadline":
        return snapshotDeadline();
      case "snapshot_undo_once":
        return snapshotUndoOnce();
      case "playlist_changed":
        return playlistChanged();
    }
  }

  return {
    step,
    close() {
      sql.close();
    },
  };
}

it("models NetEase cache, epoch, TTL, snapshot and version conflicts", async () => {
  await modelCheck<Action>(
    "netease-cache-epoch-model",
    [...actions],
    (pick) => actions[pick(actions.length)]!,
    setup,
    24,
  );
});
