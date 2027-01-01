import { collectDrift, type Drift } from "../../../shared/drift";
import { sql } from "../../../shared/d1";
import { z } from "zod";
import { upstreamVault } from "../../policy/app-accounts";
import { DurableObject } from "cloudflare:workers";
import type { Env } from "../../env";
import { Telemetry } from "../../observability/telemetry";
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
const deviceTtl = 24 * 60 * 60_000;
const storedDevice = z.object({
  device_id: z.string().min(1),
  install_id: z.string().min(1),
  cdid: z.string(),
  openudid: z.string(),
  clientudid: z.string().optional(),
  channel: z.string(),
  version_code: z.string(),
  version_name: z.string(),
  device_type: z.string(),
  device_brand: z.string(),
  os_api: z.string(),
  os_version: z.string(),
  resolution: z.string(),
  dpi: z.string(),
  host_abi: z.string().optional(),
  rom_version: z.string().optional(),
  keyBytes: z.array(z.int().min(0).max(255)).length(16),
  keyver: z.union([z.number(), z.string()]),
});

function deviceVault(env: Env) {
  try {
    return upstreamVault(env, "tomato-novel/device", storedDevice);
  } catch {
    // Public reads can still use ephemeral devices without a configured vault.
    return undefined;
  }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class TomatoRuntimeDO extends DurableObject<Pick<Env, "TOMATO_DB">> {
  private readonly library: ReturnType<typeof libraryStore>;
  private readonly tracedLibrary: (ids: {
    call_id: string;
    trace_id: string;
  }) => ReturnType<typeof libraryStore>;
  private transport: HttpTransport = new DirectHttpTransport();
  private lanes: Record<"public" | "user", LaneScheduler> = {
    public: new LaneScheduler({ maxConcurrency: 3, queueLimit: 16 }),
    user: new LaneScheduler({ maxConcurrency: 2, queueLimit: 16 }),
  };
  private readonly vault: ReturnType<typeof deviceVault>;
  private deviceMem = new Map<
    string,
    { dev: RuntimeDevice; created: number }
  >();
  private deviceMutex: Promise<void> = Promise.resolve();
  private archiveChain: Promise<unknown> = Promise.resolve();
  private alarmRunning = false;
  private snapshotRunning = false;
  private lanePorts: LaneRuntimePorts;

  constructor(
    ctx: DurableObjectState,
    env: Env,
    private readonly pause = sleep,
  ) {
    super(ctx, { TOMATO_DB: env.TOMATO_DB });
    this.vault = deviceVault(env);
    this.library = libraryStore(env);
    this.tracedLibrary = (ids) =>
      libraryStore({ ...env, trace: { ...ids, telemetry: new Telemetry() } });
    this.rows(sql`DROP TABLE IF EXISTS credential`);
    this.rows(sql`DROP TABLE IF EXISTS login_attempts`);
    this.rows(sql`CREATE TABLE IF NOT EXISTS devices (
        profile_kind TEXT NOT NULL,
        slot INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        cooldown_until INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (profile_kind, slot)
      )`);
    const columns = this.rows(sql`PRAGMA table_info(devices)`);
    if (!columns.some((row) => row.name === "device_enc"))
      this.rows(sql`ALTER TABLE devices ADD COLUMN device_enc TEXT`);
    if (columns.some((row) => row.name === "payload_cipher"))
      this.rows(sql`ALTER TABLE devices DROP COLUMN payload_cipher`);
    this.rows(sql`CREATE TABLE IF NOT EXISTS runtime_state (
        k TEXT PRIMARY KEY,
        v TEXT NOT NULL
      )`);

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

  private rows<T extends SqlRow = SqlRow>({
    text,
    params,
  }: ReturnType<typeof sql>): T[] {
    return this.ctx.storage.sql.exec(text, ...params).toArray() as T[];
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
      this.rows(
        sql`INSERT OR REPLACE INTO runtime_state (k, v) VALUES ('alarm_meta', ${JSON.stringify({ next_expected_at: nextMs, updated_at: Date.now() })})`,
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

  private liveDevice(id: string) {
    const entry = this.deviceMem.get(id);
    if (entry && Date.now() < entry.created + deviceTtl) return entry;
    this.deviceMem.delete(id);
    return undefined;
  }

  private sealDevice(
    kind: string,
    slot: number,
    dev: RuntimeDevice,
    created: number,
  ) {
    return (
      this.vault?.seal(
        { ...dev, keyBytes: Array.from(dev.keyBytes) },
        kind,
        slot,
        created,
      ) ?? null
    );
  }

  private restoreDevice(kind: "maicy" | "j3") {
    const rows = this.rows<
      DeviceSqlRow & { device_enc: string; created_at: number }
    >(
      sql`SELECT slot, created_at, device_enc FROM devices
          WHERE profile_kind=${kind} AND status='active' AND slot IN (0,1)
          AND device_enc IS NOT NULL ORDER BY slot`,
    );
    for (const { slot, device_enc, created_at: created } of rows) {
      if (this.vault && Date.now() < created + deviceTtl) {
        try {
          const data = this.vault.open(device_enc, kind, slot, created);
          const dev = this.attachDeviceSlot(kind, slot, {
            ...data,
            keyBytes: Uint8Array.from(data.keyBytes),
          });
          this.deviceMem.set(`${kind}:${slot}`, { dev, created });
          return dev;
        } catch {
          // A rotated key or invalid payload requires a fresh registration.
        }
      }
      this.rows(
        sql`UPDATE devices SET device_enc=NULL WHERE profile_kind=${kind} AND slot=${slot}`,
      );
    }
    return undefined;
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
    this
      .rows(sql`INSERT INTO devices (profile_kind, slot, status, cooldown_until, created_at, updated_at)
       VALUES (${kind},${slot},'cooldown',${until},${now},${now})
       ON CONFLICT(profile_kind, slot) DO UPDATE SET status='cooldown', device_enc=NULL, cooldown_until=excluded.cooldown_until, updated_at=excluded.updated_at`);
    this.deviceMem.delete(`${kind}:${slot}`);
  }

  private async getDevice(
    kind: "maicy" | "j3",
    signal: AbortSignal,
    record?: (
      stage:
        "device.lock" | "device.register" | "device.restore" | "device.lookup",
      start: number,
      hit?: boolean,
    ) => void,
  ): Promise<RuntimeDevice> {
    const cancelledError = () =>
      new TomatoError("INTERRUPTED", "Request cancelled", {
        retryable: true,
      });
    if (signal?.aborted) throw cancelledError();
    const lookup = Date.now();
    for (const slot of [0, 1]) {
      const dev = this.liveDevice(`${kind}:${slot}`)?.dev;
      if (dev) {
        record?.("device.lookup", lookup, true);
        return dev;
      }
    }
    record?.("device.lookup", lookup, false);
    const queued = Date.now();
    return this.withDeviceLock(async () => {
      record?.("device.lock", queued);
      const recheck = Date.now();
      if (signal?.aborted) throw cancelledError();
      for (const slot of [0, 1]) {
        const dev = this.liveDevice(`${kind}:${slot}`)?.dev;
        if (dev) {
          record?.("device.lookup", recheck, true);
          return dev;
        }
      }
      const beganRestore = Date.now();
      const restored = this.restoreDevice(kind);
      if (restored) {
        record?.("device.restore", beganRestore);
        return restored;
      }
      if (signal?.aborted) throw cancelledError();
      const listRows = () =>
        this.rows<DeviceSqlRow>(
          sql`SELECT slot, status, cooldown_until FROM devices WHERE profile_kind = ${kind}`,
        );
      const rows = listRows();
      const openSlots = usableDeviceSlots(rows, [0, 1], Date.now());
      if (openSlots.length === 0)
        throw devicePoolCooldownError(rows, Date.now());
      for (const openSlot of openSlots) {
        if (signal?.aborted) throw cancelledError();
        try {
          const began = Date.now();
          try {
            return await this.registerSlot(kind, openSlot, signal);
          } finally {
            record?.("device.register", began);
          }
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
    await this.pause(1200);
    await activatePrivilege(this.transport, dev, signal).catch(() => undefined);
    const keyRes =
      kind === "j3"
        ? await j3RegisterKey(this.transport, dev, signal)
        : await maicyRegisterKey(this.transport, dev, signal);
    if (signal?.aborted)
      throw new TomatoError("INTERRUPTED", "Request cancelled", {
        retryable: true,
      });
    dev.keyBytes = keyRes.keyBytes;
    dev.keyver = keyRes.keyver;
    const now = Date.now();
    this
      .rows(sql`INSERT INTO devices (profile_kind, slot, status, cooldown_until, created_at, updated_at, device_enc)
       VALUES (${kind},${slot},'active',0,${now},${now},${this.sealDevice(kind, slot, dev, now)})
       ON CONFLICT(profile_kind, slot) DO UPDATE SET status='active', cooldown_until=0,
       created_at=excluded.created_at, updated_at=excluded.updated_at, device_enc=excluded.device_enc`);
    const out = this.attachDeviceSlot(kind, slot, dev);
    this.deviceMem.set(`${kind}:${slot}`, { dev: out, created: now });
    return out;
  }

  private async refreshDeviceKey(kind: "maicy" | "j3", slot: number) {
    return this.withDeviceLock(async () => {
      const entry = this.liveDevice(`${kind}:${slot}`);
      if (!entry)
        throw new TomatoError("RATE_LIMITED", "Device slot is cooling down", {
          retryable: true,
        });
      const { dev, created } = entry;
      const signal = AbortSignal.timeout(30_000);
      const register = kind === "j3" ? j3RegisterKey : maicyRegisterKey;
      const keyRes = await register(this.transport, dev, signal).catch(
        async (error) => {
          if (
            error instanceof TomatoError &&
            (error.opts.upstreamCode === 110001 ||
              [401, 403, 412, 429].includes(error.opts.httpStatus ?? 0))
          )
            await this.rotateDevice(kind, slot);
          throw error;
        },
      );
      dev.keyBytes = keyRes.keyBytes;
      dev.keyver = keyRes.keyver;
      this
        .rows(sql`UPDATE devices SET device_enc=${this.sealDevice(kind, slot, dev, created)}
        WHERE profile_kind=${kind} AND slot=${slot} AND status='active' AND created_at=${created}`);
      return keyRes;
    });
  }

  private async rotateDevice(
    kind: "maicy" | "j3",
    slot: number,
    _reason?: string,
  ) {
    const now = Date.now();
    this.rows(
      sql`UPDATE devices SET status = 'cooldown', device_enc=NULL, cooldown_until = ${now + 300_000}, updated_at = ${now} WHERE profile_kind = ${kind} AND slot = ${slot} AND status = 'active'`,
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
      trace?: { trace_id: string; call_id: string };
    },
    session?: UserSessionPorts,
  ): Promise<MethodRpcResult> {
    const start = Date.now();
    const lanes: NonNullable<MethodRpcResult["doTelemetry"]>["lanes"] = [];
    const diagnostics: { drift?: Drift[] } = {};
    const phases: NonNullable<MethodRpcResult["doTelemetry"]>["phases"] = [];
    function record(
      stage: (typeof phases)[number]["stage"],
      began: number,
      hit?: boolean,
    ) {
      phases.push({
        stage,
        offset_ms: began - start,
        duration_ms: Date.now() - began,
        ...(hit === undefined ? {} : { memory_hit: hit }),
      });
    }
    const laneGate: NonNullable<LaneRuntimePorts["laneGate"]> = async (
      lane,
      pacing,
      fn,
      exclusive,
      signal,
    ) => {
      const queued = Date.now();
      return this.runInLane(
        lane,
        pacing,
        async () => {
          const began = Date.now();
          const record: (typeof lanes)[number] = {
            lane,
            pacing_ms: pacing,
            queued_ms: began - queued,
            offset_ms: began - start,
            duration_ms: 0,
          };
          lanes.push(record);
          try {
            const response = await fn();
            record.status = response.status;
            return response;
          } finally {
            record.duration_ms = Date.now() - began;
          }
        },
        exclusive,
        signal,
      );
    };
    const timing = () =>
      req.trace
        ? {
            doTelemetry: {
              ...diagnostics,
              phases,
              lanes,
              duration_ms: Date.now() - start,
            },
          }
        : {};
    try {
      const engine = new TomatoProtocolEngine(
        {
          ...this.lanePorts,
          ...(req.trace ? { observe: collectDrift(diagnostics) } : {}),
          ...session,
          ...(session
            ? {
                getUserSession: async () => {
                  const began = Date.now();
                  try {
                    return await session.getUserSession();
                  } finally {
                    record("session", began);
                  }
                },
              }
            : {}),
          laneGate,
          getDevice: (kind, signal) => this.getDevice(kind, signal, record),
        },
        AbortSignal.timeout(55_000),
      );
      return { ...(await invokeRuntimeMethod(engine, req)), ...timing() };
    } catch (e) {
      const te = toTomatoError(e);
      return {
        ok: false,
        ...timing(),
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

  async runArchiveSlice(
    bookId?: string,
    trace?: { trace_id: string; call_id: string },
  ) {
    return this.runArchiveSliceGuarded(
      bookId,
      trace ? this.tracedLibrary(trace) : this.library,
    );
  }

  private runArchiveSliceGuarded(bookId?: string, library = this.library) {
    const next = this.archiveChain.then(() =>
      this.executeArchiveSlice(bookId, library),
    );
    this.archiveChain = next.catch(() => undefined);
    return next;
  }

  private async executeArchiveSlice(
    bookId: string | undefined,
    library: ReturnType<typeof libraryStore>,
  ) {
    const engine = new TomatoProtocolEngine(
      this.lanePorts,
      AbortSignal.timeout(120_000),
    );
    return runArchiveSlice(
      {
        db: this.env.TOMATO_DB,
        library,
        upstream: engine.pub,
        sleep: this.pause,
      },
      bookId ? { bookId } : {},
    );
  }

  async getRuntimeSummary() {
    const now = Date.now();
    const rows = this.rows(
      sql`SELECT profile_kind, slot, status, cooldown_until FROM devices`,
    );
    return {
      maicy_ready: rows.filter(
        (r) =>
          r.profile_kind === "maicy" &&
          this.liveDevice(`${r.profile_kind}:${r.slot}`) &&
          Number(r.cooldown_until) <= now,
      ).length,
      j3_ready: rows.filter(
        (r) =>
          r.profile_kind === "j3" &&
          this.liveDevice(`${r.profile_kind}:${r.slot}`) &&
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
    await sql`UPDATE tomato_archive_jobs SET status = 'queued', updated_at = ${now} WHERE status = 'running' AND heartbeat_at < ${now - 10 * 60_000}`
      .prepare(this.env.TOMATO_DB)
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
    const meta = this.rows(
      sql`SELECT json_extract(v, '$.next_expected_at') AS expected FROM runtime_state WHERE k = 'alarm_meta' AND json_valid(v)`,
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
