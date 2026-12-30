import { DurableObject } from "cloudflare:workers";
import type { Env } from "../../env";
import { libraryStore } from "../../policy/library";
import {
  TomatoError,
  toTomatoError,
} from "../../../servers/tomato-novel/errors";
import {
  activatePrivilege,
  appAlertCheck,
  j3RegisterKey,
  maicyRegisterKey,
  registerDevice,
  type RuntimeDevice,
} from "../../../servers/tomato-novel/protocol/device";
import {
  DirectHttpTransport,
  type HttpTransport,
} from "../../../servers/tomato-novel/protocol/transport";
import { type LaneRuntimePorts } from "../../../servers/tomato-novel/protocol/lanes";
import { TomatoProtocolEngine } from "../../../servers/tomato-novel/protocol/engine";
import { runArchiveSlice } from "../../../servers/tomato-novel/archive/runner";
import {
  exportWeeklySnapshot,
  isWeeklyBackupDue,
} from "../../../servers/tomato-novel/archive/backup";
import {
  invokeRuntimeMethod,
  type MethodRpcResult,
  type UserSessionPorts,
} from "./rpc-types";
import { LaneScheduler } from "./lane-scheduler";
import { devicePoolCooldownError, usableDeviceSlots } from "./device-pool";
type SqlScalar = string | number | null;
type SqlRow = Record<string, SqlScalar>;
type DeviceSqlRow = SqlRow & {
  slot: number;
  status: string;
  cooldown_until: number;
};
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class TomatoRuntimeDO extends DurableObject<Pick<Env, "TOMATO_DB">> {
  private readonly library: ReturnType<typeof libraryStore>;
  private transport: HttpTransport = new DirectHttpTransport();
  private lanes: Record<"public" | "user", LaneScheduler> = {
    public: new LaneScheduler({ maxConcurrency: 3, queueLimit: 16 }),
    user: new LaneScheduler({ maxConcurrency: 2, queueLimit: 16 }),
  };
  private deviceMem = new Map<string, RuntimeDevice>();
  private deviceMutex: Promise<void> = Promise.resolve();
  private archiveChain: Promise<unknown> = Promise.resolve();
  private alarmRunning = false;
  private snapshotRunning = false;
  private lanePorts: LaneRuntimePorts;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, { TOMATO_DB: env.TOMATO_DB });
    this.library = libraryStore(env);
    this.sql("DROP TABLE IF EXISTS credential");
    this.sql("DROP TABLE IF EXISTS login_attempts");
    this.sql(
      `CREATE TABLE IF NOT EXISTS devices (
        profile_kind TEXT NOT NULL,
        slot INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        cooldown_until INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (profile_kind, slot)
      )`,
    );
    if (
      this.sql("PRAGMA table_info(devices)").some(
        (row) => row.name === "payload_cipher",
      )
    )
      this.sql("ALTER TABLE devices DROP COLUMN payload_cipher");
    this.sql(
      `CREATE TABLE IF NOT EXISTS runtime_state (
        k TEXT PRIMARY KEY,
        v TEXT NOT NULL
      )`,
    );

    const self = this;
    this.lanePorts = {
      get transport() {
        return self.transport;
      },
      getDevice: (kind, signal) => this.getDevice(kind, signal),
      rotateDevice: (kind, slot, reason) =>
        this.rotateDevice(kind, slot, reason),
      laneGate: (laneKind, pacingMs, fn, exclusive, signal) =>
        this.runInLane(laneKind, pacingMs, fn, exclusive, signal),
    };
  }

  private sql<T extends SqlRow = SqlRow>(
    query: string,
    ...params: unknown[]
  ): T[] {
    return this.ctx.storage.sql
      .exec(query, ...(params as never[]))
      .toArray() as T[];
  }

  private runInLane<T>(
    lane: "public" | "user",
    pacingMs: number,
    fn: () => Promise<T>,
    exclusive = lane === "user",
    signal?: AbortSignal,
  ): Promise<T> {
    return this.lanes[lane].run(
      fn,
      signal === undefined
        ? { pacingMs, exclusive }
        : { pacingMs, exclusive, signal },
    );
  }

  private async scheduleNextAlarm(nextMs: number, force = false) {
    const current = await this.ctx.storage.getAlarm();
    if (force || current === null || nextMs < current) {
      await this.ctx.storage.setAlarm(nextMs);
      this.sql(
        "INSERT OR REPLACE INTO runtime_state (k, v) VALUES ('alarm_meta', ?)",
        JSON.stringify({ next_expected_at: nextMs, updated_at: Date.now() }),
      );
    }
  }

  private async withDeviceLock<T>(fn: () => Promise<T>): Promise<T> {
    const prev = this.deviceMutex;
    let release!: () => void;
    this.deviceMutex = new Promise<void>((r) => {
      release = r;
    });
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  private attachDeviceSlot(
    kind: "maicy" | "j3",
    slot: number,
    dev: RuntimeDevice,
  ): RuntimeDevice {
    dev.slot = slot;
    dev.refreshKey = () => this.refreshDeviceKey(kind, slot);
    return dev;
  }

  private markSlotCooldown(
    kind: "maicy" | "j3",
    slot: number,
    cooldownMs: number,
  ): void {
    const now = Date.now();
    const until = now + cooldownMs;
    this.sql(
      `INSERT INTO devices (profile_kind, slot, status, cooldown_until, created_at, updated_at)
       VALUES (?,?,'cooldown',?,?,?)
       ON CONFLICT(profile_kind, slot) DO UPDATE SET status='cooldown', cooldown_until=excluded.cooldown_until, updated_at=excluded.updated_at`,
      kind,
      slot,
      until,
      now,
      now,
    );
    this.deviceMem.delete(`${kind}:${slot}`);
  }

  private async getDevice(
    kind: "maicy" | "j3",
    signal: AbortSignal,
  ): Promise<RuntimeDevice> {
    const cancelledError = () =>
      new TomatoError("INTERRUPTED", "Request cancelled", {
        retryable: true,
      });
    if (signal?.aborted) throw cancelledError();
    for (const slot of [0, 1]) {
      const dev = this.deviceMem.get(`${kind}:${slot}`);
      if (dev) return dev;
    }
    return this.withDeviceLock(async () => {
      if (signal?.aborted) throw cancelledError();
      for (const slot of [0, 1]) {
        const dev = this.deviceMem.get(`${kind}:${slot}`);
        if (dev) return dev;
      }
      if (signal?.aborted) throw cancelledError();
      const listRows = () =>
        this.sql<DeviceSqlRow>(
          "SELECT slot, status, cooldown_until FROM devices WHERE profile_kind = ?",
          kind,
        );
      const rows = listRows();
      const openSlots = usableDeviceSlots(rows, [0, 1], Date.now());
      if (openSlots.length === 0)
        throw devicePoolCooldownError(rows, Date.now());
      for (const openSlot of openSlots) {
        if (signal?.aborted) throw cancelledError();
        try {
          return await this.registerSlot(kind, openSlot, signal);
        } catch (e) {
          if (
            signal?.aborted ||
            (e instanceof TomatoError && e.code === "INTERRUPTED")
          )
            throw e instanceof TomatoError && e.code === "INTERRUPTED"
              ? e
              : cancelledError();
          this.markSlotCooldown(kind, openSlot, 600_000);
        }
      }
      throw devicePoolCooldownError(listRows(), Date.now());
    });
  }

  private async registerSlot(
    kind: "maicy" | "j3",
    slot: number,
    signal: AbortSignal,
  ): Promise<RuntimeDevice> {
    const base = await registerDevice(this.transport, signal);
    const profileOverrides =
      kind === "j3"
        ? {
            device_type: "23127PN0CC",
            device_brand: "Xiaomi",
            os_version: "14",
            os_api: "34",
            version_code: "61732",
            version_name: "6.1.7.32",
            channel: "xiaomi_1967_64",
            resolution: "1200*2670",
            dpi: "460",
          }
        : {
            device_type: "25053RT47C",
            device_brand: "Redmi",
            os_version: "16",
            os_api: "36",
            version_code: "72432",
            version_name: "7.2.4.32",
            channel: "xiaomi_1967_64",
            resolution: "1280*2620",
            dpi: "520",
          };
    const dev: RuntimeDevice = {
      ...base,
      ...profileOverrides,
      keyBytes: new Uint8Array(16),
      keyver: 0,
    };
    await appAlertCheck(this.transport, dev, signal).catch(() => undefined);
    await sleep(1200);
    await activatePrivilege(this.transport, dev, signal).catch(() => undefined);
    const keyRes =
      kind === "j3"
        ? await j3RegisterKey(this.transport, dev, signal)
        : await maicyRegisterKey(this.transport, dev, signal);
    dev.keyBytes = keyRes.keyBytes;
    dev.keyver = keyRes.keyver;
    const now = Date.now();
    this.sql(
      `INSERT INTO devices (profile_kind, slot, status, cooldown_until, created_at, updated_at)
       VALUES (?,?,'active',0,?,?)
       ON CONFLICT(profile_kind, slot) DO UPDATE SET status='active', cooldown_until=0, updated_at=excluded.updated_at`,
      kind,
      slot,
      now,
      now,
    );
    const out = this.attachDeviceSlot(kind, slot, dev);
    this.deviceMem.set(`${kind}:${slot}`, out);
    return out;
  }

  private async refreshDeviceKey(kind: "maicy" | "j3", slot: number) {
    return this.withDeviceLock(async () => {
      const dev = this.deviceMem.get(`${kind}:${slot}`);
      if (!dev)
        throw new TomatoError("RATE_LIMITED", "Device slot is cooling down", {
          retryable: true,
        });
      const signal = AbortSignal.timeout(30_000);
      const keyRes =
        kind === "j3"
          ? await j3RegisterKey(this.transport, dev, signal)
          : await maicyRegisterKey(this.transport, dev, signal);
      dev.keyBytes = keyRes.keyBytes;
      dev.keyver = keyRes.keyver;
      return keyRes;
    });
  }

  private async rotateDevice(
    kind: "maicy" | "j3",
    slot: number,
    _reason?: string,
  ) {
    const now = Date.now();
    this.sql(
      "UPDATE devices SET status = 'cooldown', cooldown_until = ?, updated_at = ? WHERE profile_kind = ? AND slot = ? AND status = 'active'",
      now + 300_000,
      now,
      kind,
      slot,
    );
    this.deviceMem.delete(`${kind}:${slot}`);
  }

  async runAccount(task: () => Promise<void>) {
    await this.runInLane("user", 450, task);
  }
  async invokeMethod(
    req: {
      target: "pub" | "usr";
      method: string;
      args: unknown[];
    },
    session?: UserSessionPorts,
  ): Promise<MethodRpcResult> {
    try {
      const engine = new TomatoProtocolEngine(
        session ? { ...this.lanePorts, ...session } : this.lanePorts,
        AbortSignal.timeout(55_000),
      );
      return await invokeRuntimeMethod(engine, req);
    } catch (e) {
      const te = toTomatoError(e);
      return {
        ok: false,
        code: te.code,
        reason: te.opts.reason,
        safeMessage: te.safeMessage,
        retryable: te.retryable,
        ...(te.retryAfterSec !== undefined
          ? { retryAfterSec: te.retryAfterSec }
          : {}),
        ...(te.opts.httpStatus !== undefined
          ? { httpStatus: te.opts.httpStatus }
          : {}),
        ...(te.opts.upstreamCode !== undefined
          ? { upstreamCode: te.opts.upstreamCode }
          : {}),
        ...(te.opts.trace ? { trace: te.opts.trace } : {}),
      };
    }
  }
  async wakeArchive(): Promise<{ ok: true }> {
    await this.scheduleNextAlarm(Date.now(), true);
    return { ok: true };
  }

  async runArchiveSlice(bookId?: string) {
    return this.runArchiveSliceGuarded(bookId);
  }

  private runArchiveSliceGuarded(bookId?: string) {
    const next = this.archiveChain.then(() => this.executeArchiveSlice(bookId));
    this.archiveChain = next.catch(() => undefined);
    return next;
  }

  private async executeArchiveSlice(bookId?: string) {
    const engine = new TomatoProtocolEngine(
      this.lanePorts,
      AbortSignal.timeout(120_000),
    );
    return runArchiveSlice(
      {
        db: this.env.TOMATO_DB,
        library: this.library,
        upstream: engine.pub,
      },
      bookId ? { bookId } : {},
    );
  }

  async getRuntimeSummary() {
    const now = Date.now();
    const rows = this.sql(
      "SELECT profile_kind, slot, status, cooldown_until FROM devices",
    );
    return {
      maicy_ready: rows.filter(
        (r) =>
          r.profile_kind === "maicy" &&
          this.deviceMem.has(`${r.profile_kind}:${r.slot}`) &&
          Number(r.cooldown_until) <= now,
      ).length,
      j3_ready: rows.filter(
        (r) =>
          r.profile_kind === "j3" &&
          this.deviceMem.has(`${r.profile_kind}:${r.slot}`) &&
          Number(r.cooldown_until) <= now,
      ).length,
      cooling_down: rows.filter((r) => Number(r.cooldown_until) > now).length,
      next_alarm_at: await this.ctx.storage.getAlarm(),
    };
  }

  async reconcileFromCron(): Promise<{
    rearmed_jobs: number;
    snapshot_exported: boolean;
    snapshot_week: string | null;
  }> {
    const now = Date.now();
    await this.env.TOMATO_DB.prepare(
      "UPDATE tomato_archive_jobs SET status = 'queued', updated_at = ? WHERE status = 'running' AND heartbeat_at < ?",
    )
      .bind(now, now - 10 * 60_000)
      .run();
    let rearmed = 0;
    const due = this.env.TOMATO_DB
      ? await this.env.TOMATO_DB.prepare(
          "SELECT COUNT(*) AS n FROM tomato_archive_jobs WHERE status IN ('queued','running','cooldown') AND next_run_at <= ?",
        )
          .bind(now)
          .first<{ n: number }>()
      : null;
    const currentAlarm = await this.ctx.storage.getAlarm();
    const meta = this.sql(
      "SELECT json_extract(v, '$.next_expected_at') AS expected FROM runtime_state WHERE k = 'alarm_meta' AND json_valid(v)",
    )[0];
    if (
      currentAlarm === null ||
      currentAlarm !== Number(meta?.expected) ||
      ((due?.n ?? 0) > 0 && currentAlarm > now)
    ) {
      if ((due?.n ?? 0) > 0) {
        await this.scheduleNextAlarm(now, true);
        rearmed = Number(due?.n ?? 1);
      } else if (this.env.TOMATO_DB) {
        const future = await this.env.TOMATO_DB.prepare(
          "SELECT MIN(next_run_at) AS next_at FROM tomato_archive_jobs WHERE status IN ('queued','running','cooldown') AND next_run_at > ?",
        )
          .bind(now)
          .first<{ next_at: number | null }>();
        if (future?.next_at) {
          await this.scheduleNextAlarm(
            Math.min(currentAlarm ?? Infinity, Number(future.next_at)),
            true,
          );
          rearmed = 1;
        }
      }
    }

    let snapshotExported = false;
    let week: string | null = null;
    try {
      const st = await this.env.TOMATO_DB.prepare(
        "SELECT snapshot_week FROM tomato_app_state WHERE id = 1",
      ).first<{ snapshot_week: string | null }>();
      week = st?.snapshot_week ?? null;
      if (!this.snapshotRunning && isWeeklyBackupDue(now, week)) {
        this.snapshotRunning = true;
        try {
          const exp = await exportWeeklySnapshot(
            this.env.TOMATO_DB,
            this.library,
            now,
          );
          snapshotExported = true;
          week = exp.week;
        } finally {
          this.snapshotRunning = false;
        }
      }
    } catch {
      snapshotExported = false;
    }
    return {
      rearmed_jobs: rearmed,
      snapshot_exported: snapshotExported,
      snapshot_week: week,
    };
  }

  override async alarm() {
    if (this.alarmRunning) return;
    this.alarmRunning = true;
    try {
      const res = await this.runArchiveSliceGuarded();
      if (res.nextDelayMs !== null) {
        await this.scheduleNextAlarm(
          Date.now() + Math.max(250, res.nextDelayMs),
          true,
        );
      }
    } catch {
      // Safe fallback alarm on unexpected slice failure; never log sensitive payloads.
      await this.scheduleNextAlarm(Date.now() + 30_000, true);
    } finally {
      this.alarmRunning = false;
    }
  }
}
