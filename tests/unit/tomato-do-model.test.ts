import { DatabaseSync } from "node:sqlite";
import { it, vi } from "vitest";
import assert from "node:assert/strict";
import { barrier, modelCheck } from "../support/model-check";
import {
  makeDoSql,
  trRes,
  KEY_B64,
  scanDoTables,
} from "../support/tomato-device";
import { TomatoRuntimeDO } from "../../gateway/adapters/tomato/runtime-do";
import {
  executeLaneCall,
  makePublicLane,
  type LaneRuntimePorts,
} from "../../servers/tomato-novel/protocol/lanes";
import type { RuntimeDevice } from "../../servers/tomato-novel/protocol/device";
import type { HttpTransport } from "../../servers/tomato-novel/protocol/transport";
vi.mock("cloudflare:workers", () => ({
  DurableObject: class {
    constructor(
      public ctx: unknown,
      public env: unknown,
    ) {}
  },
}));
const kinds = ["maicy", "j3"] as const;
type Kind = (typeof kinds)[number];
type Runtime = {
  lanePorts: LaneRuntimePorts;
  transport: HttpTransport;
  liveDevice: (
    id: string,
  ) => { dev: RuntimeDevice; created: number } | undefined;
};
const actions = [
  "get",
  "restart",
  "rotate",
  "renew",
  "tamper",
  "vault",
  "cancel",
  "late",
  "tick",
  "expired",
] as const;
type Action = [Kind, (typeof actions)[number], number?];
type Active = {
  created: number;
  dev: RuntimeDevice;
  keyver: RuntimeDevice["keyver"];
};
function setup() {
  const db = new DatabaseSync(":memory:");
  let now = 1700000000000,
    master = 1,
    attempts = 0,
    registrations = 0,
    version = 0;
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
  const signal = new AbortController().signal;
  let finalSignal: AbortSignal | undefined;
  let cancelRegistration: AbortController | undefined;
  let block: ReturnType<typeof barrier> | undefined;
  const transport: HttpTransport = {
    async send(req) {
      const path = new URL(req.url).pathname;
      if (path.includes("device_register")) {
        attempts++;
        if (cancelRegistration) {
          cancelRegistration.abort();
          throw new Error("cancelled transport");
        }
        registrations++;
        return trRes(
          200,
          JSON.stringify({
            device_id_str: String(7100000000000000000n + BigInt(registrations)),
            install_id_str: String(
              8100000000000000000n + BigInt(registrations),
            ),
          }),
        );
      }
      if (path.includes("registerkey")) {
        finalSignal = req.signal;
        if (block) await block.wait();
        return trRes(
          200,
          JSON.stringify({
            code: 0,
            data: { key: KEY_B64, keyver: ++version },
          }),
        );
      }
      return trRes(200, '{"code":0,"message":"success"}');
    },
  };
  function boot() {
    const runtime = new TomatoRuntimeDO(
      { storage: { sql: makeDoSql(db) } } as unknown as DurableObjectState,
      {
        CREDENTIAL_ENC_KEY: Buffer.alloc(32, master).toString("base64"),
      } as never,
      async () => {},
    ) as unknown as Runtime;
    runtime.transport = transport;
    return runtime;
  }
  let rt = boot();
  const active = new Map<Kind, Active>(),
    deadlines = new Map<string, number>(),
    sensitive = new Set<string>([
      "device_id",
      "install_id",
      "cdid",
      "openudid",
      "keyBytes",
    ]);
  const rows = (kind: Kind) =>
    db
      .prepare("SELECT * FROM devices WHERE profile_kind=? ORDER BY slot")
      .all(kind);
  function inspect() {
    const dump = scanDoTables(db);
    for (const value of sensitive)
      assert(!dump.includes(value), "device plaintext persisted");
    for (const k of kinds) {
      const expected = active.get(k);
      for (const row of rows(k)) {
        const id = k + ":" + row.slot,
          live = rt.liveDevice(id);
        const until = deadlines.get(id);
        if (until) {
          assert.equal(row.cooldown_until, until, "deadline mismatch");
          assert.equal(row.device_enc, null, "cooldown retained ciphertext");
          assert(!live, "live cooling slot");
        } else if (live) {
          assert.equal(
            live.dev.device_id,
            expected?.dev.device_id,
            "wrong live identity",
          );
          assert.equal(live.created, expected?.created, "renewal extended TTL");
          assert.equal(live.dev.keyver, expected?.keyver, "wrong live key");
          assert.equal(row.status, "active");
          assert.equal(row.created_at, expected?.created);
          assert(row.device_enc);
        }
      }
    }
  }
  async function step([kind, op, arg = 0]: Action) {
    const other = kind === "maicy" ? "j3" : "maicy",
      before = rows(other);
    if (op === "tick") now += arg;
    if (op === "expired") now += 86400000;
    for (const [k, a] of active)
      if (now - a.created >= 86400000) active.delete(k);
    if (op === "vault") {
      master++;
      active.clear();
    }
    if (op === "tamper") {
      db.prepare(
        "UPDATE devices SET device_enc='damaged' WHERE profile_kind=? AND status='active'",
      ).run(kind);
      active.delete(kind);
    }
    if (["restart", "vault", "tamper"].includes(op)) rt = boot();
    const calls = registrations,
      sent = attempts;
    const get = (s = signal) => rt.lanePorts.getDevice(kind, s);
    const until = [0, 1].map((slot) => deadlines.get(kind + ":" + slot) ?? 0);
    const earliest = Math.min(...until);
    if (op === "cancel") {
      const previous = rows(kind);
      const cooldowns = () =>
        rows(kind).map(({ slot, status, cooldown_until }) => ({
          slot,
          status,
          cooldown_until,
        }));
      const beforeAbort = cooldowns();
      await assert.rejects(get(AbortSignal.abort()), { code: "INTERRUPTED" });
      assert.deepEqual(rows(kind), previous);
      assert.equal(attempts, sent);
      if (arg === 1) {
        const controller = new AbortController(),
          gate = barrier();
        block = gate;
        const pending = get(controller.signal);
        await Promise.race([pending, gate.entered]);
        gate.release();
        controller.abort();
        block = undefined;
        await assert.rejects(pending, { code: "INTERRUPTED" });
        assert.equal(
          finalSignal,
          controller.signal,
          "registration signal forwarding",
        );
        assert.equal(attempts, sent + 1);
        assert.equal(registrations, calls + 1);
        assert.deepEqual(
          rows(kind),
          previous,
          "late cancellation committed SQLite row",
        );
        for (const slot of [0, 1])
          assert(
            !rt.liveDevice(kind + ":" + slot),
            "late cancellation committed memory",
          );
      } else if (!active.has(kind) && earliest <= now) {
        cancelRegistration = new AbortController();
        await assert.rejects(get(cancelRegistration.signal), {
          code: "INTERRUPTED",
        });
        cancelRegistration = undefined;
        assert.equal(attempts, sent + 1);
      }
      assert.deepEqual(cooldowns(), beforeAbort, "cancel changed cooldown");
      if (arg !== 1) assert.equal(registrations, calls);
    } else if (earliest > now) {
      await assert.rejects(get(), {
        code: "RATE_LIMITED",
        retryAfterSec: Math.max(1, Math.ceil((earliest - now) / 1000)),
      });
      assert.equal(attempts, sent, "sent while both slots cooling");
      assert.equal(registrations, calls, "registered while both slots cooling");
    } else {
      const previous = active.get(kind);
      const gate = barrier();
      if (!previous) block = gate;
      const pair = Promise.all([get(), get()]);
      if (!previous) {
        await Promise.race([gate.entered, pair]);
        gate.release();
        block = undefined;
      }
      const [dev, second] = await pair;
      assert.equal(dev, second, "cold singleflight");
      assert.equal(
        registrations - calls,
        previous ? 0 : 1,
        "registration count",
      );
      assert.equal(
        attempts - sent,
        previous ? 0 : 1,
        "duplicate registration send",
      );
      if (previous) {
        assert.equal(dev.device_id, previous.dev.device_id, "cold identity");
        assert.equal(dev.keyver, previous.keyver, "cold key version");
        assert.deepEqual(dev.keyBytes, previous.dev.keyBytes);
      } else {
        assert.equal(
          dev.slot,
          until.findIndex((t) => t <= now),
          "wrong slot",
        );
        deadlines.delete(kind + ":" + dev.slot);
      }
      const created = previous?.created ?? now;
      const key = Buffer.from(dev.keyBytes);
      for (const secret of [
        dev.device_id,
        dev.install_id,
        dev.cdid,
        dev.openudid,
        key.toString(),
        key.toString("hex"),
        key.toString("base64"),
        JSON.stringify([...key]),
      ])
        if (secret) sensitive.add(secret);
      active.set(kind, { dev, created, keyver: dev.keyver });
      if (op === "renew") {
        now += 10;
        const renewed = await dev.refreshKey!();
        assert.equal(dev.keyver, renewed.keyver);
        active.set(kind, { dev, created, keyver: renewed.keyver });
      }
      if (op === "late" || op === "rotate") {
        const pending =
          op === "late" ? ((block = barrier()), dev.refreshKey!()) : undefined;
        if (pending) await Promise.race([block!.entered, pending]);
        await executeLaneCall(
          {
            apiId: "test",
            lane: "public",
            host: "example.test",
            path: "/",
            sign: "none",
            pacingMs: 0,
            deviceKind: kind,
          },
          {
            ...rt.lanePorts,
            transport: {
              send: async () =>
                arg === 412 || arg === 429
                  ? trRes(arg, "{}")
                  : trRes(200, '{"code":110001}'),
            },
          },
          signal,
          makePublicLane(kind, "none"),
        );
        deadlines.set(kind + ":" + dev.slot, now + 300000);
        active.delete(kind);
        if (pending) {
          const release = block!.release;
          block = undefined;
          if (arg === 300001) {
            now += 300001;
            rt = boot();
            const replacement = await get();
            assert.notEqual(replacement.device_id, dev.device_id);
            deadlines.delete(kind + ":" + replacement.slot);
            active.set(kind, {
              dev: replacement,
              created: now,
              keyver: replacement.keyver,
            });
            const persisted = rows(kind);
            release();
            await pending;
            assert.deepEqual(
              rows(kind),
              persisted,
              "late key overwrote replacement",
            );
            inspect();
            return;
          }
          release();
          await pending;
        }
        const row = rows(kind).find((r) => r.slot === dev.slot);
        assert.equal(row?.status, "cooldown", "rotation failed");
        assert.equal(row.device_enc, null);
      }
    }
    assert.deepEqual(rows(other), before, "cross-kind mutation");
    inspect();
  }
  return {
    step,
    close() {
      clock.mockRestore();
      db.close();
    },
  };
}
it("models isolated DO slots through restart, rotation and delayed renewals", async () => {
  const required: Action[] = [];
  for (const k of kinds)
    required.push(
      [k, "cancel"],
      [k, "cancel", 1],
      [k, "get"],
      [k, "restart"],
      [k, "rotate", 110001],
      [k, "get"],
      [k, "tick", 1001],
      [k, "rotate", 412],
      [k, "tick", 298998],
      [k, "tick", 1],
      [k, "tick", 1],
      [k, "renew"],
      [k, "restart"],
      [k, "vault"],
      [k, "restart"],
      [k, "late"],
      [k, "get"],
      [k, "tamper"],
      [k, "cancel"],
      [k, "rotate", 429],
      [k, "expired"],
      [k, "late", 300001],
      [k, "restart"],
    );
  await modelCheck<Action>(
    "tomato-do-model",
    required,
    (pick) => [
      kinds[pick(2)]!,
      actions[pick(actions.length)]!,
      [412, 429, 110001, 299999, 300001][pick(5)]!,
    ],
    setup,
  );
});
