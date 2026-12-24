import { get } from "node:https";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, renameSync, existsSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { headers, decode } from "./upstream/client";
import { cookie, sign } from "./upstream/session";
import { isRiskBlocked, Fault } from "./upstream/failure";
import { media } from "../../shared/policy";
export class Busy extends Error {}
export class Invalid extends Error {}
export const MiB = 1048576;
export function allowance(used: number, n: number) {
  if (
    !Number.isSafeInteger(used) ||
    used < 0 ||
    !Number.isSafeInteger(n) ||
    n <= 0 ||
    used + n > media.bytes
  )
    throw new Busy();
  return used + n;
}
const meter = "/var/lib/bilibili-media/usage";
function save(day: number, n: number) {
  writeFileSync(meter + ".next", JSON.stringify({ day, n }), {
    flush: true,
    mode: 0o600,
  });
  renameSync(meter + ".next", meter);
}
let next = 0;
export function matches(
  status: number,
  range: string | undefined,
  start: number,
  end: number,
) {
  return (
    status === 206 &&
    range?.startsWith("bytes " + start + "-" + end + "/") &&
    Number(range.split("/")[1]) > end
  );
}
export class Reader {
  remaining = Infinity;
  constructor(public deadline: number) {}
  async read(
    path: string,
    max: number,
    start?: number,
    anon = "",
    parent?: AbortSignal,
  ) {
    const url = new URL(path.startsWith("//") ? "https:" + path : path);
    if (
      url.protocol !== "https:" ||
      url.port ||
      url.username ||
      url.password ||
      (url.hostname !== "upos-hz-mirrorakam.akamaized.net" &&
        !/(^|\.)(bilivideo\.com|bilivideo\.cn|hdslb\.com|bilibili\.com)$/.test(
          url.hostname,
        ))
    )
      throw Error();
    if (start !== undefined && max > this.remaining) throw Error();
    max = Math.min(max, this.remaining);
    if (max <= 0) throw Error();
    await wait(Math.max(0, next - Date.now()));
    const ms = Math.min(5000, this.deadline - Date.now());
    if (ms <= 0) throw new Busy();
    const day = Math.floor(Date.now() / 86400000);
    const state = existsSync(meter)
      ? JSON.parse(readFileSync(meter, "utf8"))
      : {};
    const used = state.day === day ? state.n : 0;
    // Reserve before connecting so even a process crash cannot bypass the daily limit.
    save(day, allowance(used, max));
    next = Date.now() + 1000;
    let size = 0;
    try {
      return await new Promise<Buffer>((resolve, reject) => {
        const end = (start ?? 0) + max - 1;
        get(
          url.href,
          {
            signal: parent
              ? AbortSignal.any([parent, AbortSignal.timeout(ms)])
              : AbortSignal.timeout(ms),
            headers: {
              ...headers(url, url.hostname === "api.bilibili.com" ? anon : ""),
              ...(start === undefined
                ? {}
                : { Range: "bytes=" + start + "-" + end }),
            },
          },
          async (r) => {
            try {
              if (
                r.statusCode === 429 ||
                r.statusCode === 412 ||
                r.statusCode === 503
              )
                throw new Busy();
              if (
                start === undefined
                  ? r.statusCode !== 200
                  : !matches(
                      r.statusCode!,
                      r.headers["content-range"],
                      start,
                      end,
                    )
              )
                throw Error();
              if (Number(r.headers["content-length"]) > max) throw Error();
              const chunks: Buffer[] = [];
              for await (const chunk of r) {
                size += chunk.length;
                if (size > max) throw Error();
                chunks.push(chunk);
              }
              if (start !== undefined && size !== max) throw Error();
              resolve(Buffer.concat(chunks));
            } catch (e) {
              r.destroy();
              reject(e);
            }
          },
        ).on("error", (e) => reject(e.name === "AbortError" ? new Busy() : e));
      });
    } finally {
      this.remaining -= size;
      save(day, used + size);
    }
  }
  async api(path: string, query: Record<string, string>) {
    const signal = AbortSignal.timeout(Math.max(1, this.deadline - Date.now()));
    const base = "https://api.bilibili.com";
    const load = async (route: string, parent: AbortSignal) =>
      decode(
        (await this.read(base + route, MiB, undefined, "", parent)).toString(),
        route,
      );
    try {
      const anon = await cookie(load, signal);
      const url = new URL("/x/" + path, base);
      url.search = new URLSearchParams(query).toString();
      if (path.includes("/wbi/")) await sign(url, load, signal);
      const b = await this.read(url.href, MiB, undefined, anon, signal);
      return decode(b.toString(), url.pathname);
    } catch (e) {
      if (
        signal.aborted ||
        isRiskBlocked(e) ||
        (e instanceof Fault && e.code === "BUSY") ||
        (e instanceof Error && e.name === "TimeoutError")
      )
        throw new Busy();
      throw e;
    }
  }
}
export type Page = {
  bvid: string;
  cid: string;
  duration: number;
  title?: string;
  part: number;
};
export function sidx(buf: Buffer, index: number) {
  const p = index + 8,
    v = buf[p],
    scale = buf.readUInt32BE(p + 8);
  if (buf.toString("ascii", index + 4, p) !== "sidx" || v > 1 || !scale)
    throw Error();
  const size = v ? 8 : 4,
    int = (i: number) =>
      v ? Number(buf.readBigUInt64BE(i)) : buf.readUInt32BE(i);
  let time = int(p + 12) / scale,
    offset = buf.length + int(p + 12 + size);
  const countAt = p + 14 + 2 * size,
    count = buf.readUInt16BE(countAt);
  const list = [];
  for (let i = 0; i < count; i++) {
    const at = countAt + 2 + i * 12,
      length = buf.readUInt32BE(at),
      duration = buf.readUInt32BE(at + 4) / scale;
    if (
      !Number.isSafeInteger(offset) ||
      !length ||
      length >= 2 ** 31 ||
      !duration
    )
      throw Error();
    list.push({ offset, length, time, end: time + duration });
    time += duration;
    offset += length;
  }
  return list;
}
function span(s: string) {
  if (!/^\d+-\d+$/.test(s)) throw Error();
  return s.split("-").map(Number);
}
export function audioTracks(tracks: any[]) {
  const sorted = tracks
    .filter(
      (t) =>
        Number.isFinite(t?.bandwidth) &&
        t.bandwidth > 0 &&
        (t.baseUrl ?? t.base_url) &&
        (t.SegmentBase ?? t.segment_base),
    )
    .sort(
      (a, b) =>
        Math.abs(a.bandwidth - 128000) - Math.abs(b.bandwidth - 128000) ||
        a.bandwidth - b.bandwidth,
    );
  const first = sorted[0];
  const lower = sorted.find((t) => t.bandwidth < first.bandwidth);
  return lower ? [first, lower] : sorted.slice(0, 1);
}
export async function dash(
  r: Reader,
  p: Page,
  times: number[],
  quality?: string,
) {
  const audio = !quality;
  const { dash } = await r.api("player/playurl", {
    [p.bvid.startsWith("av") ? "avid" : "bvid"]: p.bvid.replace(/^av/, ""),
    cid: p.cid,
    fnval: "16",
    qn: quality === "480p" ? "32" : "16",
    fourk: "0",
  });
  const tracks = audio
    ? audioTracks(dash.audio)
    : [
        dash.video
          .filter((v: any) => v.id === (quality === "480p" ? 32 : 16))
          .sort(
            (a: any, b: any) =>
              Number(b.codecid === 7) - Number(a.codecid === 7),
          )[0],
      ];
  const start = Math.min(...times);
  async function readTrack(track: any) {
    const base = track.SegmentBase ?? track.segment_base,
      url = track.baseUrl ?? track.base_url;
    const [zero, initEnd] = span(base.Initialization ?? base.initialization),
      [index, end] = span(base.indexRange ?? base.index_range);
    if (zero !== 0 || initEnd >= index || end > 131071 || index > end)
      throw Error();
    const head = await r.read(url, end + 1, 0);
    const last = audio
      ? Math.min(start + 60, p.duration) - 0.001
      : Math.max(...times);
    const parts = sidx(head, index).filter(
      (s) => s.end > start && s.time <= last,
    );
    if (!parts.length) throw Error();
    const length = parts.reduce((n, s) => n + s.length, 0);
    const body = await r.read(url, length, parts[0].offset);
    const input = Buffer.concat([head.subarray(0, initEnd + 1), body]);
    return { input, parts };
  }
  let selected;
  for (const track of tracks) {
    try {
      selected = await readTrack(track);
      break;
    } catch (e) {
      if (
        e instanceof Busy ||
        Date.now() >= r.deadline ||
        track === tracks.at(-1)
      )
        throw e;
    }
  }
  if (!selected) throw Error();
  const { input, parts } = selected;
  const deadline = Math.min(Date.now() + 8000, r.deadline);
  const run = (time: number, opts: string[], max: number) => {
    const timeout = deadline - Date.now();
    if (timeout < 1) throw Error();
    const out = spawnSync(
      "/usr/bin/ffmpeg",
      [
        "-nostdin",
        "-loglevel",
        audio ? "error" : "info",
        "-protocol_whitelist",
        "pipe",
        "-threads",
        "1",
        "-filter_threads",
        "1",
        "-f",
        "mov",
        "-i",
        "pipe:0",
        ...(audio
          ? ["-ss", String(Math.max(0, time - parts[0].time))]
          : [
              "-vf",
              "select=gte(t\\," +
                Math.max(0, time - parts[0].time) +
                "),showinfo",
            ]),
        ...opts,
        "pipe:1",
      ],
      { input, timeout, maxBuffer: max, killSignal: "SIGKILL" },
    );
    if (out.status !== 0 || !out.stdout?.length || out.stdout.length > max)
      throw Error();
    return out;
  };
  if (audio)
    return run(
      start,
      [
        "-t",
        String(Math.min(60, p.duration - start)),
        "-vn",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-b:a",
        "64k",
        "-f",
        "mp3",
      ],
      MiB,
    ).stdout;
  return times.map((requested) => {
    const out = run(
      requested,
      [
        "-an",
        "-frames:v",
        "1",
        "-threads",
        "1",
        "-c:v",
        "mjpeg",
        "-q:v",
        "5",
        "-f",
        "image2pipe",
      ],
      256 * 1024,
    );
    const pts = /pts_time:\s*([0-9.]+)/.exec(out.stderr.toString());
    if (!pts) throw Error();
    return {
      requested,
      actual: +(parts[0].time + Number(pts[1])).toFixed(3),
      bytes: out.stdout,
    };
  });
}
