import { execFileSync } from "node:child_process";
import {
  constants,
  closeSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { ALLOWED_UPSTREAM_HOSTS } from "../../servers/tomato-novel/protocol/transport";
import {
  decodeEnvelope,
  envelope,
} from "../../servers/netease-music/protocol/contracts";
import { endpoints } from "../../servers/netease-music/protocol/endpoints";
import { channels, classify } from "../../servers/netease-music/constants";
import type { Service } from "../contracts/registry";
export function localOnly() {
  if (process.env.CI || process.env.GITHUB_ACTIONS) throw Error("local only");
}
function check(ok: unknown): asserts ok {
  if (!ok) throw Error("unsafe local path");
}
function privateDirectory(path: string) {
  const st = lstatSync(path);
  check(
    st.isDirectory() &&
      st.uid === process.getuid?.() &&
      (st.mode & 0o7777) === 0o700 &&
      realpathSync(path) === path,
  );
}
export function readPrivateJsonFile(
  path: string,
  requireUntracked = true,
): unknown {
  localOnly();
  const st = lstatSync(path);
  check(st.isFile() && realpathSync(path) === path);
  if (requireUntracked)
    check(
      !execFileSync("git", ["ls-files", "-z", "--", path], {
        stdio: ["ignore", "pipe", "ignore"],
      }).length,
    );
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const opened = fstatSync(fd);
    check(
      opened.isFile() &&
        opened.nlink === 1 &&
        opened.uid === process.getuid?.() &&
        opened.ino === st.ino &&
        opened.dev === st.dev &&
        (opened.mode & 0o7777) === 0o600,
    );
    try {
      return JSON.parse(readFileSync(fd, "utf8"));
    } catch {
      throw Error("invalid session");
    }
  } finally {
    closeSync(fd);
  }
}
export function readSession(service: Service): unknown {
  localOnly();
  check(service === "tomato" || service === "netease");
  const dir = resolve(".local/alt-sessions");
  privateDirectory(dir);
  return readPrivateJsonFile(join(dir, service + "-session.json"), true);
}
function ensureCaptureRoot() {
  const root = join(realpathSync("/tmp"), "alt-capture");
  const repo = realpathSync(".");
  check(root !== repo && !root.startsWith(repo + "/"));
  try {
    mkdirSync(root, { mode: 0o700 });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  }
  privateDirectory(root);
  return root;
}
export function tomatoDevicePath() {
  return join(realpathSync("/tmp"), "alt-capture", "tomato-device.json");
}
export function readTomatoDevice(path = tomatoDevicePath()): unknown {
  localOnly();
  const dir = resolve(path, "..");
  if (!lstatSync(dir, { throwIfNoEntry: false })) return undefined;
  privateDirectory(dir);
  if (!lstatSync(path, { throwIfNoEntry: false })) return undefined;
  return readPrivateJsonFile(path, false);
}
export function writeTomatoDevice(data: unknown) {
  localOnly();
  const root = ensureCaptureRoot();
  const path = join(root, "tomato-device.json");
  writeFileSync(path, JSON.stringify(data), { flag: "wx", mode: 0o600 });
  return path;
}
export function capture(service: Service) {
  localOnly();
  check(service === "tomato" || service === "netease");
  const root = ensureCaptureRoot();
  const run = service + "-" + crypto.randomUUID();
  const dir = join(root, run);
  mkdirSync(dir, { mode: 0o700 });
  privateDirectory(dir);
  const pending = join(root, service + "-cleanup_pending");
  return {
    run,
    pending() {
      return !!lstatSync(pending, { throwIfNoEntry: false });
    },
    begin() {
      writeFileSync(pending, run, { flag: "wx", mode: 0o600 });
    },
    end() {
      unlinkSync(pending);
    },
    save(name: string, data: unknown) {
      check(/^[a-zA-Z0-9_-]+$/.test(name));
      privateDirectory(dir);
      writeFileSync(join(dir, name + ".json"), JSON.stringify(data), {
        flag: "wx",
        mode: 0o600,
      });
    },
  };
}
let active = false;
export async function exclusive<T>(fn: () => Promise<T>) {
  localOnly();
  if (active) throw Error("busy");
  active = true;
  try {
    return await fn();
  } finally {
    active = false;
  }
}
export function allowHost(service: Service, raw: string) {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw Error("host denied");
  }
  if (
    u.protocol !== "https:" ||
    u.username ||
    u.password ||
    u.port ||
    !(service === "tomato"
      ? ALLOWED_UPSTREAM_HOSTS.has(u.hostname)
      : [channels.weapi, channels.eapi, channels.android].some(
          (h) => h === u.origin,
        ))
  )
    throw Error("host denied");
}
type MusicCall = { endpoint: string; args: Record<string, unknown> };
export class SendGate {
  failure?: string;
  stopped = false;
  private busy = false;
  private last = 0;
  private owned?: string;
  private cleanup: "removePlaylist" | "library" | null = null;
  constructor(readonly service: Service) {}
  confirmPrivate(id: string) {
    if (this.stopped || this.owned || !/^\d{1,24}$/.test(id))
      throw Error("ownership");
    this.owned = id;
  }
  private inspectMusic(data: unknown, call?: MusicCall) {
    const d = decodeEnvelope(
      call?.endpoint === "intelligence"
        ? endpoints.intelligence.contract.envelope
        : envelope,
      data,
    );
    if (d.body === undefined) return;
    const body = d.body as Record<string, unknown>;
    // Only a confirmed duplicate-add refusal on this run's own list permits deletion.
    if (
      this.owned &&
      call?.endpoint === "editTracks" &&
      call.args.pid === this.owned &&
      call.args.op === "add" &&
      d.reason == null &&
      body?.code === 502 &&
      body.reason == null &&
      body.message === "歌曲已存在" &&
      classify(200, 502) === "UPSTREAM_REJECTED"
    ) {
      this.cleanup = "removePlaylist";
    }
    decodeEnvelope(envelope, body);
  }
  async send<T>(
    url: string,
    send: () => Promise<T>,
    inspect: (reply: T) => { status: number; data: unknown },
    call?: MusicCall,
  ) {
    localOnly();
    const step = this.cleanup;
    if (
      this.busy ||
      (this.stopped &&
        (!step ||
          !call ||
          call.endpoint !== step ||
          url !== channels.weapi ||
          (step === "removePlaylist" &&
            call.args.ids !== JSON.stringify([this.owned]))))
    ) {
      this.stopped = true;
      this.cleanup = null;
      throw Error("circuit_broken");
    }
    this.cleanup = null;
    this.busy = true;
    try {
      allowHost(this.service, url);
      const wait = this.last + 1500 - Date.now();
      if (wait > 0) await delay(wait);
      if (this.stopped && !step) throw Error();
      this.last = Date.now();
      const reply = await send();
      const { status, data } = inspect(reply);
      if (status !== 200) throw Error("refused");
      try {
        if (this.service === "netease") this.inspectMusic(data, call);
        else {
          const d = data as Record<string, unknown>;
          const code = d?.code ?? d?.code_i32;
          if (
            (code !== 0 && code !== "0") ||
            (d.code_i32 !== undefined && d.code_i32 !== 0)
          )
            throw Error();
        }
      } catch {
        throw Error("refused");
      }
      if (step === "removePlaylist") this.cleanup = "library";
      return reply;
    } catch (error) {
      this.stopped = true;
      const refused = error instanceof Error && error.message === "refused";
      this.failure ??= refused ? "business_or_http" : "transport_or_decode";
      throw Error(refused ? "refused" : "circuit_broken");
    } finally {
      this.busy = false;
    }
  }
}
export class WriteGuard {
  pending = false;
  constructor(
    private lock: { begin(): void; end(): void; pending?(): boolean },
  ) {
    this.pending = lock.pending?.() ?? false;
  }
  async withOwnedResource(spec: {
    initial(): Promise<void>;
    create(): Promise<string>;
    owned(id: string): Promise<void>;
    exercise(
      id: string,
      defer: (fn: () => Promise<void>) => void,
    ): Promise<void>;
    remove(id: string): Promise<void>;
    verify(id: string): Promise<void>;
  }) {
    if (this.pending) throw Error("cleanup_pending");
    await spec.initial();
    try {
      this.lock.begin();
    } catch {
      this.pending = this.lock.pending?.() ?? true;
      throw Error(this.pending ? "cleanup_pending" : "lock failed");
    }
    this.pending = true;
    try {
      const id = await spec.create();
      await spec.owned(id);
      const cleanup = [() => spec.remove(id)];
      try {
        await spec.exercise(id, (fn) => cleanup.push(fn));
      } finally {
        for (const undo of cleanup.reverse()) await undo();
        await spec.verify(id);
        this.lock.end();
        this.pending = false;
      }
    } catch {
      throw Error(this.pending ? "cleanup_pending" : "roundtrip failed");
    }
  }
}
