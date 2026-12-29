import { DurableObject } from "cloudflare:workers";
import type { Env } from "../../env";
import { libraryStore } from "../../policy/library";
import { encodeQrMatrix } from "../../apps/qr-matrix";
import type { SafeAccountDto } from "../../apps/provider";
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
  b64decode,
  b64encode,
} from "../../../servers/tomato-novel/protocol/crypto";
import {
  DirectHttpTransport,
  validateUpstreamUrl,
  type HttpTransport,
  type TransportRequest,
  type TransportResponse,
} from "../../../servers/tomato-novel/protocol/transport";
import {
  hasSessionCookie,
  jarToString,
  mergeSetCookieLines,
  parseCookieInput,
  type CookieJar,
} from "../../../servers/tomato-novel/protocol/http-json";
import { type LaneRuntimePorts } from "../../../servers/tomato-novel/protocol/lanes";
import { TomatoProtocolEngine } from "../../../servers/tomato-novel/protocol/engine";
import { runArchiveSlice } from "../../../servers/tomato-novel/archive/runner";
import {
  exportWeeklySnapshot,
  isWeeklyBackupDue,
} from "../../../servers/tomato-novel/archive/backup";
import { CredentialVault } from "./vault-crypto";
import type { MethodRpcResult, RpcResult } from "./rpc-types";

const UA_BROWSER =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const PUBLIC_METHODS = new Set([
  "search",
  "discover",
  "bookDetail",
  "bookView",
  "resolveLink",
  "directory",
  "itemInfo",
  "summaries",
  "searchBookText",
  "fetchBatch155",
  "readChapter",
  "communityRead",
]);
const USER_METHODS = new Set([
  "communityWrite",
  "shelfList",
  "shelfWrite",
  "progressList",
  "progressUpload",
  "marksRemote",
  "messages",
]);

const APPROVED_QR_REDIRECT_SUFFIXES = ["fanqienovel.com", "snssdk.com"];

type LaneState = {
  queue: { exclusive: boolean; pacingMs: number; start: () => void }[];
  active: number;
  exclusive: boolean;
  timer?: ReturnType<typeof setTimeout>;
  lastStartAt: number;
};

type DevicePayload = Omit<RuntimeDevice, "keyBytes" | "slot" | "refreshKey"> & {
  keyBytesB64: string;
  keyver: string;
};

function err<T = never>(
  status: number,
  code: string,
  message: string,
  opts: { retryable?: boolean; retryAfterSec?: number } = {},
): RpcResult<T> {
  return {
    ok: false,
    status,
    code,
    message,
    retryable: opts.retryable ?? false,
    ...(opts.retryAfterSec !== undefined
      ? { retryAfterSec: opts.retryAfterSec }
      : {}),
  };
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class TomatoRuntimeDO extends DurableObject<Env> {
  private vault: CredentialVault | null = null;
  private transport: HttpTransport = new DirectHttpTransport();
  private lanes: Record<"public" | "user", LaneState> = {
    public: { queue: [], active: 0, exclusive: false, lastStartAt: 0 },
    user: { queue: [], active: 0, exclusive: false, lastStartAt: 0 },
  };
  private deviceMem = new Map<
    string,
    { updatedAt: number; dev: RuntimeDevice }
  >();
  private deviceMutex: Promise<void> = Promise.resolve();
  private userJarMutex: Promise<void> = Promise.resolve();
  private archiveChain: Promise<unknown> = Promise.resolve();
  private alarmRunning = false;
  private snapshotRunning = false;
  private lanePorts: LaneRuntimePorts;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql(
      `CREATE TABLE IF NOT EXISTS devices (
        profile_kind TEXT NOT NULL,
        slot INTEGER NOT NULL,
        payload_cipher TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'active',
        cooldown_until INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (profile_kind, slot)
      )`,
    );
    this.sql(
      `CREATE TABLE IF NOT EXISTS credential (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        jar_cipher TEXT NOT NULL DEFAULT '',
        credential_epoch INTEGER NOT NULL DEFAULT 0,
        session_status TEXT NOT NULL DEFAULT 'unbound',
        auth_method TEXT,
        account_id TEXT,
        display_name TEXT,
        connected_at INTEGER,
        credential_updated_at INTEGER,
        last_verified_at INTEGER,
        last_error_code TEXT,
        updated_at INTEGER NOT NULL
      )`,
    );
    this.sql("INSERT OR IGNORE INTO credential (id, updated_at) VALUES (1, 0)");
    try {
      this.sql("ALTER TABLE credential ADD COLUMN auth_method TEXT");
    } catch {
      // Column already present.
    }
    this.sql(
      `CREATE TABLE IF NOT EXISTS login_attempts (
        attempt_id TEXT PRIMARY KEY,
        owner_hash TEXT NOT NULL,
        method TEXT NOT NULL DEFAULT 'qr',
        state_cipher TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        last_poll_at INTEGER NOT NULL DEFAULT 0,
        cached_status_json TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL
      )`,
    );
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
      getUserSession: () => this.getUserSessionInternal(),
      saveUserJar: (jar, epoch) => this.saveUserJarInternal(jar, epoch),
      applyUserSetCookies: (setCookies, epoch) =>
        this.applyUserSetCookiesInternal(setCookies, epoch),
      markUserExpired: (epoch) => this.markUserExpiredInternal(epoch),
      laneGate: (laneKind, pacingMs, fn, exclusive, signal) =>
        this.runInLane(laneKind, pacingMs, fn, exclusive, signal),
    };
  }

  private sql(query: string, ...params: unknown[]) {
    return this.ctx.storage.sql
      .exec(query, ...(params as never[]))
      .toArray() as unknown as Record<string, any>[];
  }

  private getVault(): CredentialVault {
    if (!this.vault)
      this.vault = new CredentialVault(this.env.CREDENTIAL_ENC_KEY);
    return this.vault;
  }

  private async runInLane<T>(
    lane: "public" | "user",
    pacingMs: number,
    fn: () => Promise<T>,
    exclusive = lane === "user",
    signal?: AbortSignal,
  ): Promise<T> {
    const s = this.lanes[lane];
    if (s.queue.length + s.active >= 16)
      throw new TomatoError("BUSY", "Runtime lane queue is full", {
        retryable: true,
        retryAfterSec: 3,
      });
    return new Promise<T>((resolve, reject) => {
      const abort = () => {
        const index = s.queue.indexOf(entry);
        if (index >= 0) s.queue.splice(index, 1);
        reject(new TomatoError("INTERRUPTED", "Cancelled before dispatch"));
        this.drainLane(lane);
      };
      const entry = {
        exclusive,
        pacingMs,
        start: () => {
          signal?.removeEventListener("abort", abort);
          void (async () => {
            try {
              resolve(await fn());
            } catch (error) {
              reject(error);
            } finally {
              s.active--;
              s.exclusive = false;
              this.drainLane(lane);
            }
          })();
        },
      };
      if (signal?.aborted) return abort();
      signal?.addEventListener("abort", abort, { once: true });
      s.queue.push(entry);
      this.drainLane(lane);
    });
  }

  private drainLane(lane: "public" | "user") {
    const s = this.lanes[lane];
    if (s.timer !== undefined) clearTimeout(s.timer);
    s.timer = undefined;
    const head = s.queue[0];
    if (
      !head ||
      s.exclusive ||
      (head.exclusive && s.active) ||
      s.active >= (lane === "public" ? 3 : 2)
    )
      return;
    const wait = s.lastStartAt + head.pacingMs - Date.now();
    if (wait > 0) {
      s.timer = setTimeout(() => this.drainLane(lane), wait);
      return;
    }
    s.queue.shift();
    s.lastStartAt = Date.now();
    s.active++;
    s.exclusive = head.exclusive;
    head.start();
    if (s.queue.length) this.drainLane(lane);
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

  private async withUserJarLock<T>(fn: () => Promise<T>): Promise<T> {
    const prev = this.userJarMutex;
    let release!: () => void;
    this.userJarMutex = new Promise<void>((r) => {
      release = r;
    });
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  private hydrateDevice(payload: DevicePayload): RuntimeDevice {
    const { keyBytesB64, ...rest } = payload;
    return {
      ...rest,
      keyBytes: b64decode(keyBytesB64),
      keyver: payload.keyver,
    };
  }

  private devicePayloadOf(dev: RuntimeDevice): DevicePayload {
    return {
      device_id: dev.device_id,
      install_id: dev.install_id,
      cdid: dev.cdid,
      openudid: dev.openudid,
      clientudid: dev.clientudid,
      channel: dev.channel,
      version_code: dev.version_code,
      version_name: dev.version_name,
      device_type: dev.device_type,
      device_brand: dev.device_brand,
      os_api: dev.os_api,
      os_version: dev.os_version,
      resolution: dev.resolution,
      dpi: dev.dpi,
      host_abi: dev.host_abi,
      rom_version: dev.rom_version,
      keyBytesB64: b64encode(dev.keyBytes),
      keyver: String(dev.keyver),
    };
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

  private async loadUsableDevice(
    kind: "maicy" | "j3",
    slot: number,
  ): Promise<RuntimeDevice | null> {
    const rows = this.sql(
      "SELECT payload_cipher, status, cooldown_until, updated_at FROM devices WHERE profile_kind = ? AND slot = ?",
      kind,
      slot,
    );
    const row = rows[0];
    if (
      !row ||
      (row.status !== "active" && row.status !== "cooldown") ||
      Number(row.cooldown_until) > Date.now() ||
      !row.payload_cipher
    )
      return null;
    const updatedAt = Number(row.updated_at);
    const cached = this.deviceMem.get(`${kind}:${slot}`);
    if (cached && cached.updatedAt === updatedAt)
      return this.attachDeviceSlot(kind, slot, cached.dev);
    try {
      const payload = await this.getVault().decryptJson<DevicePayload>(
        String(row.payload_cipher),
        `tomato:v1:device-key:${kind}:${slot}`,
      );
      const dev = this.attachDeviceSlot(
        kind,
        slot,
        this.hydrateDevice(payload),
      );
      if (row.status !== "active")
        this.sql(
          "UPDATE devices SET status = 'active', cooldown_until = 0 WHERE profile_kind = ? AND slot = ?",
          kind,
          slot,
        );
      this.deviceMem.set(`${kind}:${slot}`, { updatedAt, dev });
      return dev;
    } catch {
      return null;
    }
  }

  private devicePoolCooldownError(rows: Record<string, any>[]): TomatoError {
    const now = Date.now();
    const untils = rows
      .map((r) => Number(r.cooldown_until))
      .filter((t) => t > now);
    const minUntil = untils.length ? Math.min(...untils) : 0;
    return new TomatoError("RATE_LIMITED", "Device pool cooling down", {
      retryable: true,
      retryAfterSec: minUntil
        ? Math.max(1, Math.ceil((minUntil - now) / 1000))
        : 30,
    });
  }

  private markSlotCooldown(
    kind: "maicy" | "j3",
    slot: number,
    cooldownMs: number,
  ): void {
    const now = Date.now();
    const until = now + cooldownMs;
    this.sql(
      `INSERT INTO devices (profile_kind, slot, payload_cipher, status, cooldown_until, created_at, updated_at)
       VALUES (?,?,'','cooldown',?,?,?)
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
      const dev = await this.loadUsableDevice(kind, slot);
      if (dev) return dev;
    }
    return this.withDeviceLock(async () => {
      if (signal?.aborted) throw cancelledError();
      for (const slot of [0, 1]) {
        const dev = await this.loadUsableDevice(kind, slot);
        if (dev) return dev;
      }
      if (signal?.aborted) throw cancelledError();
      const listRows = () =>
        this.sql(
          "SELECT slot, status, cooldown_until FROM devices WHERE profile_kind = ?",
          kind,
        );
      const rows = listRows();
      const coolingSlots = new Set(
        rows
          .filter(
            (r) =>
              r.status === "cooldown" && Number(r.cooldown_until) > Date.now(),
          )
          .map((r) => Number(r.slot)),
      );
      const openSlots = [0, 1].filter((s) => !coolingSlots.has(s));
      if (coolingSlots.size === 2 || openSlots.length === 0)
        throw this.devicePoolCooldownError(rows);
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
      throw this.devicePoolCooldownError(listRows());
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
    const cipher = await this.getVault().encryptJson(
      this.devicePayloadOf(dev),
      `tomato:v1:device-key:${kind}:${slot}`,
    );
    const now = Date.now();
    this.sql(
      `INSERT INTO devices (profile_kind, slot, payload_cipher, status, cooldown_until, created_at, updated_at)
       VALUES (?,?,?,'active',0,?,?)
       ON CONFLICT(profile_kind, slot) DO UPDATE SET payload_cipher=excluded.payload_cipher, status='active', cooldown_until=0, updated_at=excluded.updated_at`,
      kind,
      slot,
      cipher,
      now,
      now,
    );
    const out = this.attachDeviceSlot(kind, slot, dev);
    this.deviceMem.set(`${kind}:${slot}`, { updatedAt: now, dev: out });
    return out;
  }

  private async refreshDeviceKey(kind: "maicy" | "j3", slot: number) {
    return this.withDeviceLock(async () => {
      const rows = this.sql(
        "SELECT payload_cipher, status, cooldown_until FROM devices WHERE profile_kind = ? AND slot = ?",
        kind,
        slot,
      );
      const row = rows[0];
      if (
        !row ||
        row.status !== "active" ||
        Number(row.cooldown_until) > Date.now()
      )
        throw new TomatoError("RATE_LIMITED", "Device slot is cooling down", {
          retryable: true,
          retryAfterSec: Math.max(
            1,
            Math.ceil((Number(row?.cooldown_until ?? 0) - Date.now()) / 1000),
          ),
        });
      const payload = await this.getVault().decryptJson<DevicePayload>(
        String(row.payload_cipher),
        `tomato:v1:device-key:${kind}:${slot}`,
      );
      const dev = this.hydrateDevice(payload);
      const signal = AbortSignal.timeout(30_000);
      const keyRes =
        kind === "j3"
          ? await j3RegisterKey(this.transport, dev, signal)
          : await maicyRegisterKey(this.transport, dev, signal);
      dev.keyBytes = keyRes.keyBytes;
      dev.keyver = keyRes.keyver;
      const cipher = await this.getVault().encryptJson(
        this.devicePayloadOf(dev),
        `tomato:v1:device-key:${kind}:${slot}`,
      );
      const now = Date.now();
      this.sql(
        "UPDATE devices SET payload_cipher = ?, updated_at = ? WHERE profile_kind = ? AND slot = ?",
        cipher,
        now,
        kind,
        slot,
      );
      const out = this.attachDeviceSlot(kind, slot, dev);
      this.deviceMem.set(`${kind}:${slot}`, { updatedAt: now, dev: out });
      return { keyBytes: out.keyBytes, keyver: out.keyver };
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

  private async getUserSessionInternal() {
    const rows = this.sql(
      "SELECT jar_cipher, credential_epoch, session_status FROM credential WHERE id = 1",
    );
    const r = rows[0];
    if (!r || !r.jar_cipher)
      return {
        status: String(r?.session_status ?? "unbound"),
        jar: {} as CookieJar,
        epoch: Number(r?.credential_epoch ?? 0),
      };
    try {
      const jar = await this.getVault().decryptJson<CookieJar>(
        String(r.jar_cipher),
        "tomato:v1:user-jar",
      );
      return {
        status: String(r.session_status),
        jar,
        epoch: Number(r.credential_epoch),
      };
    } catch {
      throw new TomatoError("MAINTENANCE", "Credential vault unavailable", {
        retryable: false,
      });
    }
  }

  private async applyUserSetCookiesInternal(
    setCookies: string[],
    epoch: number,
  ): Promise<void> {
    if (!setCookies.length) return;
    await this.withUserJarLock(async () => {
      const rows = this.sql(
        "SELECT jar_cipher, credential_epoch, session_status FROM credential WHERE id = 1",
      );
      const r = rows[0];
      if (
        !r ||
        Number(r.credential_epoch) !== epoch ||
        r.session_status !== "active" ||
        !r.jar_cipher
      )
        return;
      const jar = await this.getVault().decryptJson<CookieJar>(
        String(r.jar_cipher),
        "tomato:v1:user-jar",
      );
      const before = JSON.stringify(jar);
      mergeSetCookieLines(jar, setCookies);
      if (JSON.stringify(jar) === before) return;
      const cipher = await this.getVault().encryptJson(
        jar,
        "tomato:v1:user-jar",
      );
      const now = Date.now();
      this.sql(
        "UPDATE credential SET jar_cipher = ?, credential_updated_at = ?, updated_at = ? WHERE id = 1 AND credential_epoch = ? AND session_status = 'active'",
        cipher,
        now,
        now,
        epoch,
      );
    });
  }

  private async saveUserJarInternal(jar: CookieJar, epoch: number) {
    const cipher = await this.getVault().encryptJson(jar, "tomato:v1:user-jar");
    const now = Date.now();
    this.sql(
      "UPDATE credential SET jar_cipher = ?, credential_updated_at = ?, updated_at = ? WHERE id = 1 AND credential_epoch = ?",
      cipher,
      now,
      now,
      epoch,
    );
  }

  private async markUserExpiredInternal(epoch: number) {
    const now = Date.now();
    this.sql(
      "UPDATE credential SET credential_epoch = credential_epoch + 1, session_status = 'expired', last_error_code = 'SESSION_EXPIRED', updated_at = ? WHERE id = 1 AND credential_epoch = ?",
      now,
      epoch,
    );
    await this.mirrorAccountToD1();
  }

  private async mirrorAccountToD1() {
    const rows = this.sql("SELECT * FROM credential WHERE id = 1");
    const r = rows[0];
    if (!r) return;
    const now = Date.now();
    await this.env.TOMATO_DB.prepare(
      `INSERT INTO tomato_app_state (id, connected, session_status, account_id, display_name, connected_at, last_verified_at, last_error_code, updated_at)
       VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET connected=excluded.connected, session_status=excluded.session_status, account_id=excluded.account_id, display_name=excluded.display_name, connected_at=excluded.connected_at, last_verified_at=excluded.last_verified_at, last_error_code=excluded.last_error_code, updated_at=excluded.updated_at`,
    )
      .bind(
        r.session_status === "active" && r.jar_cipher ? 1 : 0,
        String(r.session_status),
        r.account_id ?? null,
        r.display_name ?? null,
        r.connected_at ?? null,
        r.last_verified_at ?? null,
        r.last_error_code ?? null,
        now,
      )
      .run();
  }

  private readSafeAccount(): SafeAccountDto {
    const r = this.sql("SELECT * FROM credential WHERE id = 1")[0];
    if (!r)
      return {
        connected: false,
        session_status: "unbound",
        auth_method: null,
        display_name: null,
        account_id: null,
        connected_at: null,
        last_verified_at: null,
        last_error_code: null,
      };
    const active = r.session_status === "active" && Boolean(r.jar_cipher);
    return {
      connected: active,
      session_status: String(
        r.session_status,
      ) as SafeAccountDto["session_status"],
      auth_method: (r.auth_method
        ? String(r.auth_method)
        : null) as SafeAccountDto["auth_method"],
      display_name: r.display_name ? String(r.display_name).slice(0, 80) : null,
      account_id: r.account_id ? String(r.account_id) : null,
      connected_at: r.connected_at ? Number(r.connected_at) : null,
      last_verified_at: r.last_verified_at ? Number(r.last_verified_at) : null,
      last_error_code: r.last_error_code ? String(r.last_error_code) : null,
    };
  }

  // ======================== Generic protocol RPC ========================

  async invokeMethod(req: {
    target: "pub" | "usr";
    method: string;
    args: unknown[];
  }): Promise<MethodRpcResult> {
    try {
      const allowed = req.target === "pub" ? PUBLIC_METHODS : USER_METHODS;
      if (!allowed.has(req.method) || !Array.isArray(req.args))
        return {
          ok: false,
          code: "INVALID_ARGUMENTS",
          safeMessage: "Unsupported protocol method",
          retryable: false,
        };
      const engine = new TomatoProtocolEngine(
        this.lanePorts,
        AbortSignal.timeout(55_000),
      );
      const target = (req.target === "pub"
        ? engine.pub
        : engine.usr) as unknown as Record<
        string,
        (...args: any[]) => Promise<unknown>
      >;
      const value = await target[req.method]!(...req.args);
      return { ok: true, value };
    } catch (e) {
      const te = toTomatoError(e);
      return {
        ok: false,
        code: te.code,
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

  // ======================== Account modal RPC ========================

  async getAccountStatus() {
    const account = this.readSafeAccount();
    return {
      ok: true as const,
      value: {
        slug: "tomato-novel",
        app_name: "番茄小说",
        methods: ["qr", "cookie"],
        account,
        qr_poll_interval_ms: 2000,
        qr_ttl_ms: 55000,
        limits: { cookie_max_chars: 16384, password_max_chars: 512 },
      },
    };
  }

  async startQrLogin(ownerHash: string): Promise<RpcResult<unknown>> {
    try {
      return await this.runInLane("user", 450, async () => {
        const now = Date.now();
        this.sql(
          "UPDATE login_attempts SET status = 'expired', state_cipher = '' WHERE owner_hash = ? AND status IN ('new', 'scanned')",
          ownerHash,
        );
        const jar: CookieJar = {};
        const baseHeaders = {
          "User-Agent": UA_BROWSER,
          Referer: "https://fanqienovel.com/main/writer/login",
        };
        await this.sendModal(
          "GET",
          "https://fanqienovel.com/main/writer/login",
          baseHeaders,
          jar,
          15_000,
        ).catch(() => null);

        const qs = new URLSearchParams({
          passport_jssdk_version: "3.0.16",
          passport_jssdk_type: "normal",
          aid: "2503",
          language: "zh",
          account_sdk_source: "web",
          need_logo: "true",
          next: "https://fanqienovel.com/",
        });
        const r = await this.sendModal(
          "GET",
          `https://fanqienovel.com/passport/web/get_qrcode/?${qs}`,
          baseHeaders,
          jar,
          20_000,
        );
        const d = r.json?.data;
        const payload =
          typeof d?.qrcode_index_url === "string" ? d.qrcode_index_url : "";
        if (r.status !== 200 || !d?.token || !payload || d.captcha) {
          return err(
            502,
            "UPSTREAM_UNAVAILABLE",
            "Could not issue QR code; try again or use cookie",
            {
              retryable: true,
            },
          );
        }
        try {
          validateUpstreamUrl(payload);
        } catch {
          return err(
            502,
            "UPSTREAM_UNAVAILABLE",
            "Invalid QR payload returned",
          );
        }
        const matrix = encodeQrMatrix(payload);
        const expRaw = Number(d.expire_time ?? 0);
        const expMs =
          expRaw > 0 ? (expRaw < 1e12 ? expRaw * 1000 : expRaw) : now + 55_000;
        const expiresAt = Math.min(expMs, now + 55_000);
        const attemptId = crypto.randomUUID();
        const cipher = await this.getVault().encryptJson(
          { token: String(d.token), jar, payload },
          `tomato:v1:login-attempt:${attemptId}`,
        );
        this.sql(
          `INSERT INTO login_attempts (attempt_id, owner_hash, method, state_cipher, status, expires_at, last_poll_at, cached_status_json, created_at)
           VALUES (?,?, 'qr', ?, 'new', ?, 0, ?, ?)`,
          attemptId,
          ownerHash,
          cipher,
          expiresAt,
          JSON.stringify({ status: "new", error_code: null }),
          now,
        );
        return {
          ok: true as const,
          value: {
            attempt_id: attemptId,
            method: "qr" as const,
            status: "new" as const,
            size: matrix.length,
            matrix,
            expires_at: expiresAt,
          },
        };
      });
    } catch (e) {
      return this.mapModalException(e);
    }
  }

  async pollQrLogin(
    ownerHash: string,
    attemptId: string,
  ): Promise<RpcResult<unknown>> {
    try {
      return await this.runInLane("user", 450, () =>
        this.pollQrExclusive(ownerHash, attemptId),
      );
    } catch (e) {
      return this.mapModalException(e);
    }
  }

  private async pollQrExclusive(
    ownerHash: string,
    attemptId: string,
  ): Promise<RpcResult<unknown>> {
    try {
      const rows = this.sql(
        "SELECT * FROM login_attempts WHERE attempt_id = ?",
        attemptId,
      );
      const row = rows[0];
      if (!row || String(row.owner_hash) !== ownerHash)
        return err(404, "ATTEMPT_NOT_FOUND", "QR attempt not found");

      const terminal = ["confirmed", "expired", "failed"].includes(
        String(row.status),
      );
      if (terminal) {
        const cached = safeParse(String(row.cached_status_json));
        return {
          ok: true,
          value: {
            attempt_id: attemptId,
            status: String(row.status),
            expires_at: Number(row.expires_at),
            account: row.status === "confirmed" ? this.readSafeAccount() : null,
            error_code: cached?.error_code ? String(cached.error_code) : null,
          },
        };
      }

      const now = Date.now();
      if (now > Number(row.expires_at)) {
        this.sql(
          "UPDATE login_attempts SET status = 'expired', state_cipher = '', cached_status_json = ? WHERE attempt_id = ?",
          JSON.stringify({ status: "expired", error_code: null }),
          attemptId,
        );
        return {
          ok: true,
          value: {
            attempt_id: attemptId,
            status: "expired",
            expires_at: Number(row.expires_at),
            account: null,
            error_code: null,
          },
        };
      }

      if (now - Number(row.last_poll_at) < 1500) {
        const cached = safeParse(String(row.cached_status_json));
        return {
          ok: true,
          value: {
            attempt_id: attemptId,
            status: String(cached?.status ?? row.status),
            expires_at: Number(row.expires_at),
            account: null,
            error_code: null,
          },
        };
      }

      this.sql(
        "UPDATE login_attempts SET last_poll_at = ? WHERE attempt_id = ?",
        now,
        attemptId,
      );
      const state = await this.getVault().decryptJson<{
        token: string;
        jar: CookieJar;
        payload: string;
      }>(String(row.state_cipher), `tomato:v1:login-attempt:${attemptId}`);

      const qs = new URLSearchParams({
        passport_jssdk_version: "3.0.16",
        passport_jssdk_type: "normal",
        aid: "2503",
        language: "zh",
        account_sdk_source: "web",
        token: state.token,
        next: "https://fanqienovel.com/",
      });

      const finishStatus = (
        status: "expired" | "failed",
        errorCode: string | null = null,
      ) => {
        this.sql(
          "UPDATE login_attempts SET status = ?, state_cipher = '', cached_status_json = ? WHERE attempt_id = ?",
          status,
          JSON.stringify({ status, error_code: errorCode }),
          attemptId,
        );
        return {
          ok: true as const,
          value: {
            attempt_id: attemptId,
            status,
            expires_at: Number(row.expires_at),
            account: null,
            error_code: errorCode,
          },
        };
      };

      const persistAttempt = async (jar: CookieJar) => {
        const cipher = await this.getVault().encryptJson(
          { token: state.token, jar, payload: state.payload },
          `tomato:v1:login-attempt:${attemptId}`,
        );
        this.sql(
          "UPDATE login_attempts SET state_cipher = ? WHERE attempt_id = ?",
          cipher,
          attemptId,
        );
      };

      let r: {
        status: number;
        json: any;
        setCookies: string[];
        headers: Headers;
      } | null = null;
      try {
        r = await this.sendModal(
          "GET",
          `https://fanqienovel.com/passport/web/check_qrconnect/?${qs}`,
          {
            "User-Agent": UA_BROWSER,
            Referer: "https://fanqienovel.com/main/writer/login",
            Accept: "application/json",
          },
          state.jar,
          20_000,
        );
      } catch {
        // Transient network failure keeps last cached status.
        const cached = safeParse(String(row.cached_status_json));
        return {
          ok: true,
          value: {
            attempt_id: attemptId,
            status: String(cached?.status ?? "new"),
            expires_at: Number(row.expires_at),
            account: null,
            error_code: null,
          },
        };
      }

      await persistAttempt(state.jar);
      const d = r.json?.data;
      const upstreamStatus = String(d?.status || "");
      const redirectUrl = String(
        d?.redirect_url || r.headers.get("location") || "",
      );

      if (upstreamStatus === "expired") return finishStatus("expired");
      if (upstreamStatus === "scanned") {
        this.sql(
          "UPDATE login_attempts SET status = 'scanned', cached_status_json = ? WHERE attempt_id = ?",
          JSON.stringify({ status: "scanned", error_code: null }),
          attemptId,
        );
        return {
          ok: true,
          value: {
            attempt_id: attemptId,
            status: "scanned",
            expires_at: Number(row.expires_at),
            account: null,
            error_code: null,
          },
        };
      }

      const confirmed =
        upstreamStatus === "confirmed" ||
        upstreamStatus === "success" ||
        (r.status === 302 && Boolean(redirectUrl));
      if (!confirmed && !redirectUrl) {
        this.sql(
          "UPDATE login_attempts SET status = 'new', cached_status_json = ? WHERE attempt_id = ?",
          JSON.stringify({ status: "new", error_code: null }),
          attemptId,
        );
        return {
          ok: true,
          value: {
            attempt_id: attemptId,
            status: "new",
            expires_at: Number(row.expires_at),
            account: null,
            error_code: null,
          },
        };
      }

      // Follow manual redirects on allowlisted passport domains.
      let hopUrl = redirectUrl;
      for (let hop = 0; hop < 10 && hopUrl; hop++) {
        let u: URL;
        try {
          u = new URL(hopUrl, "https://fanqienovel.com/");
        } catch {
          break;
        }
        if (!isApprovedRedirectHost(u.hostname)) break;
        const hopRes = await this.sendModal(
          "GET",
          u.toString(),
          {
            "User-Agent": UA_BROWSER,
            Referer: "https://fanqienovel.com/main/writer/login",
            Accept: "text/html,*/*",
          },
          state.jar,
          20_000,
        );
        await persistAttempt(state.jar);
        if (
          hasSessionCookie(state.jar) &&
          ![301, 302, 303, 307, 308].includes(hopRes.status)
        )
          break;
        const loc = hopRes.headers.get("location");
        if (![301, 302, 303, 307, 308].includes(hopRes.status) || !loc) break;
        hopUrl = new URL(loc, u).toString();
      }

      const sessionKey = d?.user_data?.session_key;
      if (!hasSessionCookie(state.jar) && sessionKey)
        state.jar.sessionid = String(sessionKey);
      if (!hasSessionCookie(state.jar))
        return finishStatus("failed", "SESSION_VERIFY_FAILED");

      if (!state.jar.passport_csrf_token) {
        await this.sendModal(
          "GET",
          "https://fanqienovel.com/",
          {
            "User-Agent": UA_BROWSER,
            Referer: "https://fanqienovel.com/main/writer/login",
          },
          state.jar,
          15_000,
        ).catch(() => null);
      }

      const info = await this.sendModal(
        "GET",
        "https://fanqienovel.com/api/user/info/v2",
        {
          "User-Agent": UA_BROWSER,
          Accept: "application/json",
          Origin: "https://fanqienovel.com",
          Referer: "https://fanqienovel.com/",
        },
        state.jar,
        20_000,
      );
      if (info.json?.code !== 0 || !(Number(info.json?.data?.id) > 1))
        return finishStatus("failed", "SESSION_VERIFY_FAILED");

      const credRow = this.sql(
        "SELECT credential_updated_at FROM credential WHERE id = 1",
      )[0];
      if (Number(credRow?.credential_updated_at ?? 0) > Number(row.created_at))
        return finishStatus("failed", "SUPERSEDED_BY_NEWER_LOGIN");

      const nowMs = Date.now();
      const accountId = String(info.json.data.id);
      const displayName = String(
        info.json.data.name || info.json.data.screen_name || "",
      ).slice(0, 80);
      const jarCipher = await this.getVault().encryptJson(
        state.jar,
        "tomato:v1:user-jar",
      );
      this.sql(
        `UPDATE credential SET jar_cipher = ?, credential_epoch = credential_epoch + 1, session_status = 'active', auth_method = 'qr', account_id = ?, display_name = ?, connected_at = ?, credential_updated_at = ?, last_verified_at = ?, last_error_code = NULL, updated_at = ? WHERE id = 1`,
        jarCipher,
        accountId,
        displayName,
        nowMs,
        nowMs,
        nowMs,
        nowMs,
      );
      await this.mirrorAccountToD1();
      this.sql(
        "UPDATE login_attempts SET status = 'expired', state_cipher = '', cached_status_json = ? WHERE status IN ('new', 'scanned') AND attempt_id != ?",
        JSON.stringify({ status: "expired", error_code: null }),
        attemptId,
      );
      this.sql(
        "UPDATE login_attempts SET status = 'confirmed', state_cipher = '', cached_status_json = ? WHERE attempt_id = ?",
        JSON.stringify({ status: "confirmed", error_code: null }),
        attemptId,
      );
      return {
        ok: true,
        value: {
          attempt_id: attemptId,
          status: "confirmed",
          expires_at: Number(row.expires_at),
          account: this.readSafeAccount(),
          error_code: null,
        },
      };
    } catch (e) {
      return this.mapModalException(e);
    }
  }

  async cancelQrLogin(
    ownerHash: string,
    attemptId: string,
  ): Promise<RpcResult<{ cancelled: true }>> {
    try {
      return await this.runInLane<RpcResult<{ cancelled: true }>>(
        "user",
        450,
        async () => {
          const rows = this.sql(
            "SELECT owner_hash FROM login_attempts WHERE attempt_id = ?",
            attemptId,
          );
          if (rows[0] && String(rows[0].owner_hash) !== ownerHash)
            return err(404, "ATTEMPT_NOT_FOUND", "QR attempt not found");
          this.sql(
            "UPDATE login_attempts SET status = 'expired', state_cipher = '', cached_status_json = ? WHERE attempt_id = ?",
            JSON.stringify({ status: "expired", error_code: null }),
            attemptId,
          );
          return { ok: true, value: { cancelled: true } };
        },
      );
    } catch (e) {
      return this.mapModalException(e);
    }
  }

  async connectCookie(
    cookieHeader: string,
  ): Promise<RpcResult<SafeAccountDto>> {
    try {
      let candidate: CookieJar;
      try {
        candidate = parseCookieInput(cookieHeader);
      } catch {
        return err(
          422,
          "CREDENTIAL_INVALID",
          "Cookie header format is invalid",
        );
      }
      return await this.runInLane("user", 450, async () => {
        const info = await this.sendModal(
          "GET",
          "https://fanqienovel.com/api/user/info/v2",
          {
            "User-Agent": UA_BROWSER,
            Accept: "application/json",
            Origin: "https://fanqienovel.com",
            Referer: "https://fanqienovel.com/",
          },
          candidate,
          20_000,
        );
        if (
          info.status !== 200 ||
          info.json?.code !== 0 ||
          !(Number(info.json?.data?.id) > 1)
        )
          return err(
            422,
            "CREDENTIAL_INVALID",
            "Upstream rejected this cookie; existing connection was kept",
          );

        if (!candidate.passport_csrf_token) {
          await this.sendModal(
            "GET",
            "https://fanqienovel.com/",
            { "User-Agent": UA_BROWSER, Referer: "https://fanqienovel.com/" },
            candidate,
            15_000,
          ).catch(() => null);
        }
        const now = Date.now();
        const cipher = await this.getVault().encryptJson(
          candidate,
          "tomato:v1:user-jar",
        );
        this.sql(
          `UPDATE credential SET jar_cipher = ?, credential_epoch = credential_epoch + 1, session_status = 'active', auth_method = 'cookie', account_id = ?, display_name = ?, connected_at = COALESCE(connected_at, ?), credential_updated_at = ?, last_verified_at = ?, last_error_code = NULL, updated_at = ? WHERE id = 1`,
          cipher,
          String(info.json.data.id),
          String(info.json.data.name || info.json.data.screen_name || "").slice(
            0,
            80,
          ),
          now,
          now,
          now,
          now,
        );
        // Scrub any in-flight QR attempts so they cannot overwrite this newer cookie.
        this.sql(
          "UPDATE login_attempts SET status = 'expired', state_cipher = '', cached_status_json = ? WHERE status IN ('new', 'scanned')",
          JSON.stringify({ status: "expired", error_code: null }),
        );
        await this.mirrorAccountToD1();
        return { ok: true as const, value: this.readSafeAccount() };
      });
    } catch (e) {
      return this.mapModalException(e);
    }
  }

  async verifySession(): Promise<RpcResult<SafeAccountDto>> {
    try {
      return await this.runInLane("user", 450, async () => {
        const session = await this.getUserSessionInternal();
        if (!Object.keys(session.jar).length)
          return { ok: true as const, value: this.readSafeAccount() };
        const info = await this.sendModal(
          "GET",
          "https://fanqienovel.com/api/user/info/v2",
          {
            "User-Agent": UA_BROWSER,
            Accept: "application/json",
            Origin: "https://fanqienovel.com",
            Referer: "https://fanqienovel.com/",
          },
          session.jar,
          20_000,
        );
        const now = Date.now();
        if (
          info.status === 200 &&
          info.json?.code === 0 &&
          Number(info.json?.data?.id) > 1
        ) {
          const cipher = await this.getVault().encryptJson(
            session.jar,
            "tomato:v1:user-jar",
          );
          this.sql(
            "UPDATE credential SET jar_cipher = ?, session_status = 'active', last_verified_at = ?, last_error_code = NULL, updated_at = ? WHERE id = 1",
            cipher,
            now,
            now,
          );
        } else if (info.json?.code === -1 || info.status === 401) {
          this.sql(
            "UPDATE credential SET credential_epoch = credential_epoch + 1, session_status = 'expired', last_error_code = 'SESSION_EXPIRED', updated_at = ? WHERE id = 1",
            now,
          );
        } else {
          return err(
            502,
            "UPSTREAM_UNAVAILABLE",
            "Account verification failed; try again later",
            {
              retryable: true,
            },
          );
        }
        await this.mirrorAccountToD1();
        return { ok: true as const, value: this.readSafeAccount() };
      });
    } catch (e) {
      return this.mapModalException(e);
    }
  }

  async disconnectSession(upstreamLogout: boolean) {
    try {
      return await this.runInLane("user", 450, async () => {
        let outcome: "confirmed" | "not_requested" | "unconfirmed" =
          "not_requested";
        if (upstreamLogout) {
          try {
            const session = await this.getUserSessionInternal();
            if (Object.keys(session.jar).length) {
              const qs = new URLSearchParams({
                passport_jssdk_version: "3.0.16",
                passport_jssdk_type: "normal",
                aid: "2503",
                language: "zh",
                account_sdk_source: "web",
                next: "https://fanqienovel.com/",
              });
              const headers: Record<string, string> = {
                "User-Agent": UA_BROWSER,
                Origin: "https://fanqienovel.com",
                Referer: "https://fanqienovel.com/",
                Cookie: jarToString(session.jar),
              };
              if (session.jar.passport_csrf_token)
                headers["x-tt-passport-csrf-token"] =
                  session.jar.passport_csrf_token;
              const logoutRes = await this.transport.send({
                url: `https://fanqienovel.com/passport/web/logout/?${qs}`,
                method: "POST",
                headers,
                timeoutMs: 20_000,
                signal: AbortSignal.timeout(20_000),
              });
              const check = await this.sendModal(
                "GET",
                "https://fanqienovel.com/api/user/info/v2",
                { "User-Agent": UA_BROWSER, Accept: "application/json" },
                { ...session.jar },
                15_000,
              );
              if (
                (logoutRes.status === 302 || logoutRes.status === 200) &&
                check.json?.code === -1
              )
                outcome = "confirmed";
              else outcome = "unconfirmed";
            }
          } catch {
            outcome = "unconfirmed";
          }
        }
        const now = Date.now();
        this.sql(
          `UPDATE credential SET jar_cipher = '', credential_epoch = credential_epoch + 1, session_status = 'unbound', auth_method = NULL, account_id = NULL, display_name = NULL, connected_at = NULL, credential_updated_at = ?, last_verified_at = NULL, last_error_code = NULL, updated_at = ? WHERE id = 1`,
          now,
          now,
        );
        this.sql(
          "UPDATE login_attempts SET status = 'expired', state_cipher = '', cached_status_json = ? WHERE status IN ('new', 'scanned')",
          JSON.stringify({ status: "expired", error_code: null }),
        );
        await this.mirrorAccountToD1();
        return {
          ok: true as const,
          value: { disconnected: true as const, upstream_logout: outcome },
        };
      });
    } catch (e) {
      return this.mapModalException(e);
    }
  }

  private async sendModal(
    method: "GET" | "POST",
    url: string,
    headers: Record<string, string>,
    jar: CookieJar,
    timeoutMs: number,
  ): Promise<TransportResponse & { json: any }> {
    const h = { ...headers };
    const ck = jarToString(jar);
    if (ck) h["Cookie"] = ck;
    const req: TransportRequest = {
      url,
      method,
      headers: h,
      timeoutMs,
      signal: AbortSignal.timeout(timeoutMs),
    };
    const res = await this.transport.send(req);
    mergeSetCookieLines(jar, res.setCookies);
    let json: any = null;
    try {
      if (res.body.byteLength) json = res.json();
    } catch {
      json = null;
    }
    return { ...res, json };
  }

  private mapModalException(e: unknown): RpcResult<never> {
    const te = toTomatoError(e);
    if (te.code === "MAINTENANCE")
      return err(
        503,
        "CREDENTIAL_VAULT_UNAVAILABLE",
        "Credential vault unavailable",
        {
          retryable: false,
        },
      );
    if (te.code === "RATE_LIMITED" || te.code === "BUSY")
      return err(429, te.code, "Too many requests; retry later", {
        retryable: true,
        retryAfterSec: te.retryAfterSec ?? 3,
      });
    return err(
      502,
      "UPSTREAM_UNAVAILABLE",
      "Upstream request failed; try again later",
      {
        retryable: true,
      },
    );
  }

  // ======================== Archive & maintenance ========================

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
        library: libraryStore(this.env),
        upstream: engine.pub,
      },
      bookId ? { bookId } : {},
    );
  }

  async getRuntimeSummary() {
    const now = Date.now();
    const rows = this.sql(
      "SELECT profile_kind, status, cooldown_until FROM devices",
    );
    return {
      maicy_ready: rows.filter(
        (r) =>
          r.profile_kind === "maicy" &&
          r.status === "active" &&
          Number(r.cooldown_until) <= now,
      ).length,
      j3_ready: rows.filter(
        (r) =>
          r.profile_kind === "j3" &&
          r.status === "active" &&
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
    this.sql(
      "DELETE FROM login_attempts WHERE expires_at < ? OR (status IN ('confirmed', 'expired', 'failed') AND last_poll_at < ?)",
      now - 300_000,
      now - 300_000,
    );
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
            libraryStore(this.env),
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

  async alarm() {
    if (this.alarmRunning) return;
    this.alarmRunning = true;
    try {
      const now = Date.now();
      this.sql(
        "DELETE FROM login_attempts WHERE expires_at < ? OR (status IN ('confirmed', 'expired', 'failed') AND last_poll_at < ?)",
        now - 300_000,
        now - 300_000,
      );
      // Clear expired global batch backoff marker after it has passed (jobs revive in runner).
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

function safeParse(s: string): any {
  try {
    return JSON.parse(s);
  } catch {
    return {};
  }
}

function isApprovedRedirectHost(host: string): boolean {
  const h = host.toLowerCase();
  return APPROVED_QR_REDIRECT_SUFFIXES.some(
    (suffix) => h === suffix || h.endsWith("." + suffix),
  );
}
