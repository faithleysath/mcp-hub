import { createServer } from "node:http";
import { z } from "zod";
import { mediaTools } from "./tools";
import { resolve } from "./resolve";
import {
  Busy,
  Invalid,
  MiB,
  Reader,
  dash,
  type Page,
  transfer,
  ffmpeg,
  runMediaProcess,
  validateR2,
} from "./stream";
import {
  timeline,
  resize,
  feature,
  analyse,
  sheet,
  dimensions,
} from "./vision";
import { pack, unpack, init } from "./jpeg";
type Frame = ReturnType<typeof feature>;
const cache = new Map<string, { data: any; until: number; size: number }>();
let total = 0;
async function memo(key: string, minutes: number, load: () => Promise<any>) {
  const old = cache.get(key);
  if (old && old.until > Date.now()) {
    cache.delete(key);
    cache.set(key, old);
    return old.data;
  }
  const data = await load();
  if (data?.structuredContent?.coverage?.complete === false) return data;
  const size = Buffer.byteLength(JSON.stringify(data));
  total += size - (old?.size ?? 0);
  cache.set(key, { data, until: Date.now() + minutes * 60000, size });
  while (total > 24 * MiB || cache.size > 1024) {
    const first = cache.keys().next().value!;
    total -= cache.get(first)!.size;
    cache.delete(first);
  }
  return data;
}
async function page(
  r: Reader,
  a: { video: string; part: number },
): Promise<Page> {
  let id;
  try {
    id = resolve(a.video);
  } catch {
    throw new Invalid();
  }
  const q: Record<string, string> = {};
  if (id.bvid) q.bvid = id.bvid;
  else if (id.aid) q.aid = id.aid;
  else throw new Invalid();
  const v = await memo(JSON.stringify(q), 30, async () => {
    const pages = await r.api("player/pagelist", q);
    const bvid = q.bvid ?? "av" + q.aid;
    if (!Array.isArray(pages) || !pages.length) throw Error();
    return {
      bvid,
      pages: pages.map((x: any) => ({
        cid: String(x.cid),
        duration: x.duration,
        title: typeof x.part === "string" ? x.part.slice(0, 256) : "",
      })),
    };
  });
  if (id.part && a.part && id.part !== a.part) throw new Invalid();
  const part = a.part ?? id.part ?? 1;
  const p = v.pages[part - 1];
  if (
    !p ||
    !/^\d+$/.test(p.cid) ||
    !Number.isInteger(p.duration) ||
    p.duration < 1
  )
    throw new Invalid();
  return { ...p, bvid: v.bvid, part };
}
const query = (p: Page) => ({
  [p.bvid.startsWith("av") ? "aid" : "bvid"]: p.bvid.replace(/^av/, ""),
  cid: p.cid,
});
async function atlas(r: Reader, p: Page) {
  const a = await memo("shot:" + p.cid, 30, () =>
    r.api("player/videoshot", { ...query(p), index: "1" }),
  );
  const times = timeline(a.index);
  const { img_x_len: x, img_y_len: y, img_x_size: w, img_y_size: h } = a;
  if (
    ![x, y, w, h].every((n) => Number.isSafeInteger(n) && n > 0) ||
    x * y * w * h > 16000000
  )
    throw Error();
  const group = x * y;
  let left = 6 * MiB;
  async function load(g: number) {
    const b = await r.read(a.image[g], Math.min(left, 2 * MiB));
    left -= b.length;
    const img = await unpack(b);
    return (i: number, small = false) =>
      resize(
        img,
        small ? 192 : w,
        small ? 108 : h,
        (i % x) * w,
        Math.floor((i % group) / x) * h,
        w,
        h,
      );
  }
  return { times, group, load };
}
const image = (bytes: Buffer) => ({
  type: "image",
  mimeType: "image/jpeg",
  data: bytes.toString("base64"),
});
async function overview(r: Reader, p: Page, a: any) {
  const { times, group, load } = await atlas(r, p);
  const end = Math.min(a.start + a.duration, p.duration);
  const first = Math.max(
      0,
      times.findLastIndex((t) => t <= a.start),
    ),
    begin = Math.floor(first / group);
  const frames: Frame[] = [];
  let i = first;
  for (
    let g = begin;
    g < begin + 6 && i < times.length && times[i] < end && frames.length < 600;
    g++
  ) {
    if (Date.now() + 1800 >= r.deadline) break;
    try {
      const crop = await load(g);
      for (
        ;
        i < (g + 1) * group &&
        i < times.length &&
        times[i] < end &&
        frames.length < 600;
        i++
      )
        frames.push(feature(crop(i, true), times[i]));
    } catch (e) {
      if (!frames.length) throw e;
      break;
    }
  }
  if (!frames.length) throw Error();
  const complete = i >= times.length || times[i] >= end;
  let { chosen, segments, peaks } = analyse(frames, a.frames);
  let jpeg;
  if (a.include_images)
    for (const [w, q, n] of [
      [208, 65, 12],
      [208, 46, 12],
      [208, 46, 8],
      [144, 40, 8],
    ]) {
      if (Date.now() + 250 > r.deadline) break;
      if (chosen.length > n) chosen = analyse(frames, n).chosen;
      const b = await pack(sheet(frames, chosen, w), q);
      if (b.length < 80000) {
        jpeg = image(b);
        break;
      }
    }
  const coverage = {
    start: times[first],
    end: complete ? end : times[i],
    complete,
    ...(!complete ? { next_start_seconds: times[i] } : {}),
  };
  segments.at(-1)!.end = coverage.end;
  return {
    content: [
      {
        type: "text",
        text:
          "Overview: orange shows changes, blue shows edge density. Representative frames (seconds): " +
          chosen.map((x) => x.time).join(", ") +
          (complete ? "" : "; resume at " + times[i] + " seconds"),
      },
      ...(jpeg ? [jpeg] : []),
    ],
    structuredContent: {
      video: p.bvid,
      part: p.part,
      duration: p.duration,
      source: "videoshot",
      coverage,
      sampling: { sampled_frames: frames.length, method: "index" },
      segments,
      peaks,
      frames: chosen.map((x) => ({
        time: x.time,
        edge_density: +x.edge.toFixed(3),
      })),
    },
  };
}
async function fallback(r: Reader, p: Page, times: number[]) {
  const a = await atlas(r, p);
  const list: { requested: number; actual: number; bytes: Buffer }[] = [];
  let g = -1,
    crop;
  for (const requested of [...times].sort((a, b) => a - b)) {
    const i = Math.max(
        0,
        a.times.findLastIndex((t) => t <= requested),
      ),
      group = Math.floor(i / a.group);
    if (g !== group) {
      crop = await a.load(group);
      g = group;
    }
    list.push({
      requested,
      actual: a.times[i],
      bytes: await pack(crop!(i), 65),
    });
  }
  return times.map((t) => list.find((x) => x.requested === t)!);
}
async function frames(r: Reader, p: Page, a: any) {
  const t: number[] = a.timestamps;
  if (Math.max(...t) >= p.duration || Math.max(...t) - Math.min(...t) > 60)
    throw new Invalid();
  r.remaining = 4 * MiB;
  let source = "dash",
    list;
  try {
    list = await dash(r, p, t, a.quality);
    if (
      !Array.isArray(list) ||
      list.reduce((n, x) => n + x.bytes.length, 0) > 256 * 1024
    )
      throw Error();
  } catch (e) {
    if (e instanceof Busy) throw e;
    source = "videoshot_fallback";
    list = await fallback(r, p, t);
  }
  if (list.reduce((n, x) => n + x.bytes.length, 0) > 256 * 1024) throw Error();
  return {
    content: [
      {
        type: "text",
        text:
          (source === "dash" ? "Partial decode" : "Preview fallback") +
          "; timestamps (seconds): " +
          list.map((x) => x.actual).join(", "),
      },
      ...list.map((x) => image(x.bytes)),
    ],
    structuredContent: {
      video: p.bvid,
      part: p.part,
      source,
      frames: list.map(({ bytes, ...x }) => ({ ...x, ...dimensions(bytes) })),
    },
  };
}
export async function subtitles(r: Reader, p: Page, a: any) {
  const { start } = a,
    language = a.language === "auto" ? "zh" : a.language,
    end = Math.min(start + a.duration, p.duration);
  {
    const info = await r.api("player/wbi/v2", query(p));
    const subs = info.subtitle;
    if (
      !info.need_login_subtitle &&
      !subs?.need_login_subtitle &&
      Array.isArray(subs?.subtitles)
    ) {
      const tracks = subs.subtitles
        .filter(
          (x: any) =>
            x.subtitle_url &&
            x.lan?.replace(/^ai-/, "").split("-")[0] === language,
        )
        .sort(
          (x: any, y: any) =>
            Number(x.lan.startsWith("ai-")) - Number(y.lan.startsWith("ai-")),
        );
      for (const track of tracks) {
        const key = JSON.stringify([
          "subbody",
          p.cid,
          track.id_str ?? track.id ?? track.lan,
          language,
        ]);
        const cached = (cache.get(key)?.until ?? 0) > Date.now();
        try {
          const body = await memo(key, 30, async () => {
            const raw = JSON.parse(
              (await r.read(track.subtitle_url, MiB)).toString(),
            );
            const rows = raw.body
              .filter(
                (s: any) =>
                  Number.isFinite(s.from) &&
                  Number.isFinite(s.to) &&
                  s.to > s.from &&
                  typeof s.content === "string" &&
                  s.content.trim(),
              )
              .map((s: any) => ({
                start: s.from,
                end: s.to,
                text: s.content.trim(),
              }));
            if (!rows.length) throw Error();
            return { rows, fetched_at: new Date().toISOString() };
          });
          const segments = body.rows.filter(
            (s: any) => s.end > start && s.start < end,
          );
          return {
            source: "subtitle",
            subtitle_kind: track.lan.startsWith("ai-") ? "ai" : "human",
            start,
            end,
            language,
            segments,
            cached,
            fetched_at: body.fetched_at,
          };
        } catch (e) {
          if (e instanceof Busy || Date.now() + 1500 >= r.deadline)
            throw new Busy();
        }
      }
    }
  }
  return { code: "NOT_FOUND" };
}
import { mkdtemp, rm, stat } from "node:fs/promises";
import { createWriteStream } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { size } from "../../shared/files";
import { stamps } from "../../shared/media";
const url = z.string().max(2048);
const input = { url, size_bytes: size };
export const schemas = {
  overview: mediaTools.overview.inputSchemaObj,
  frames: mediaTools.frames.inputSchemaObj,
  subtitles: mediaTools.subtitles.inputSchemaObj,
  audio_clip: mediaTools.audio_clip.inputSchemaObj.safeExtend({ url }),
  video_clip: mediaTools.video_clip.inputSchemaObj.extend({ url }),
  video_frames: z.strictObject({ ...input, timestamps: stamps }),
  video_overview: z.strictObject({ ...input, frames: z.int().min(1).max(12) }),
  audio_window: z.strictObject({
    ...input,
    start_sec: z.int().min(0),
    duration_sec: z.int().min(1).max(60),
  }),
};
async function processFile(r: Reader, tool: string, a: any) {
  const res = await transfer(r, a.url, a.size_bytes);
  const dir = await mkdtemp(join(tmpdir(), "media-"));
  try {
    const path = join(dir, "input");
    await pipeline(res.body!, createWriteStream(path, { mode: 0o600 }));
    if ((await stat(path)).size !== a.size_bytes) throw new Invalid();
    const args = [
      "-protocol_whitelist",
      "file",
      "-format_whitelist",
      "mov,matroska,webm,mp3,wav,flac,ogg,aac",
    ];
    const probe = await runMediaProcess(
      r,
      "/usr/bin/ffprobe",
      [
        "-v",
        "error",
        ...args,
        "-show_entries",
        "format=duration",
        "-of",
        "csv=p=0",
        path,
      ],
      4096,
      Date.now() + 5000,
    );
    const duration = Number(probe.stdout?.toString());
    if (!Number.isFinite(duration) || duration <= 0) throw new Invalid();
    if (tool === "audio_window") {
      if (a.start_sec >= duration) throw new Invalid();
      const bytes = await ffmpeg(
        r,
        [
          ...args,
          "-ss",
          String(a.start_sec),
          "-i",
          path,
          "-t",
          String(a.duration_sec),
          "-vn",
          "-ac",
          "1",
          "-ar",
          "16000",
          "-b:a",
          "64k",
          "-f",
          "mp3",
          "pipe:1",
        ],
        MiB,
      );
      return { duration, data: bytes.toString("base64") };
    }
    const overview = tool === "video_overview",
      count = Math.max(2, Math.min(48, Math.ceil(duration)));
    const timestamps: number[] = overview
      ? Array.from({ length: count }, (_, i) => (i * duration) / count)
      : a.timestamps;
    const content = [],
      frames: Frame[] = [];
    for (const time of timestamps) {
      if (time >= duration) throw new Invalid();
      const b = await ffmpeg(
        r,
        [
          ...args,
          "-ss",
          String(time),
          "-i",
          path,
          "-frames:v",
          "1",
          "-vf",
          overview
            ? "scale=192:108"
            : "scale=640:360:force_original_aspect_ratio=decrease",
          "-c:v",
          "mjpeg",
          "-threads",
          "1",
          "-f",
          "image2pipe",
          "pipe:1",
        ],
        256 * 1024,
      );
      if (overview) frames.push(feature(await unpack(b), time));
      else content.push(image(b));
    }
    if (!overview) return { structuredContent: { timestamps }, content };
    const { chosen, segments, peaks } = analyse(frames, a.frames);
    segments.at(-1)!.end = duration;
    return {
      structuredContent: {
        segments,
        peaks,
        timestamps: chosen.map((x) => x.time),
      },
      content: [image(await pack(sheet(frames, chosen, 208), 65))],
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
async function processTask(
  tool: keyof typeof schemas,
  a: any,
  signal: AbortSignal,
) {
  const r = new Reader(Date.now() + (a.url ? 30000 : 20000), signal);
  if (a.url) validateR2(a.url);
  if (a.size_bytes) return processFile(r, tool, a);
  const p = await page(r, a);
  if (
    p.duration > (tool === "overview" ? 7200 : 3600) ||
    (a.start ?? a.start_sec) >= p.duration
  )
    throw new Invalid();
  if (tool === "audio_clip" || tool === "video_clip") {
    const video = tool === "video_clip";
    r.remaining = 100 * MiB;
    const data = await dash(r, p, [a.start_sec], video ? "360p" : undefined, {
      duration: a.duration_sec,
      video,
    });
    if (Array.isArray(data)) throw new Invalid();
    await transfer(
      r,
      a.url,
      data.length,
      data,
      video ? "video/mp4" : "audio/mpeg",
    );
    return { size_bytes: data.length };
  }
  if (tool === "subtitles") return subtitles(r, p, a);
  if (tool === "frames") return frames(r, p, a);
  const key = JSON.stringify([p.cid, a.start, a.duration, a.frames]);
  const cached = (cache.get(key)?.until ?? 0) > Date.now();
  const result = await memo(key, 360, async () => ({
    ...(await overview(r, p, { ...a, include_images: true })),
    fetched_at: new Date().toISOString(),
  }));
  return {
    ...result,
    content: a.include_images ? result.content : result.content.slice(0, 1),
    cached,
  };
}
const jobs = new Map<
  string,
  { result: Promise<unknown>; stop: AbortController; clients: number }
>();
let tail = Promise.resolve();
export function mediaServer() {
  const ready = init();
  return createServer(async (req, res) => {
    try {
      await ready;
      if (
        (req.url === "/health" || req.url === "/internal/health") &&
        req.method === "GET"
      )
        return res.end('{"ok":true}');
      if (req.method !== "POST" || req.url !== "/internal/media")
        return res.writeHead(404).end();

      let size = 0;
      const chunks: Buffer[] = [];
      for await (const c of req) {
        if ((size += c.length) > 65536) throw new Invalid();
        chunks.push(c);
      }
      const body = JSON.parse(Buffer.concat(chunks).toString());
      const tool = body.tool;
      if (typeof tool !== "string" || !Object.hasOwn(schemas, tool))
        throw new Invalid();
      const parsed = schemas[tool as keyof typeof schemas].safeParse(body.args);
      if (!parsed.success) throw new Invalid();
      const key = JSON.stringify([tool, parsed.data]);
      let job = jobs.get(key);
      if (job?.stop.signal.aborted) throw new Busy();
      if (!job) {
        if (jobs.size >= 3) throw new Busy();
        const expires = Date.now() + 21000;
        const stop = new AbortController();
        const result = tail
          .then(() => {
            if (stop.signal.aborted || Date.now() >= expires) throw new Busy();
            return processTask(
              tool as keyof typeof schemas,
              parsed.data,
              stop.signal,
            );
          })
          .finally(() => jobs.delete(key));
        job = { result, stop, clients: 0 };
        jobs.set(key, job);
        tail = result.then(
          () => {},
          () => {},
        );
      }
      const active = job;
      active.clients++;
      res.once("close", () => {
        if (--active.clients === 0 && !res.writableFinished)
          active.stop.abort();
      });
      const result = await active.result;
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(result));
    } catch (e) {
      res
        .writeHead(e instanceof Busy ? 429 : e instanceof Invalid ? 400 : 502)
        .end();
    }
  });
}
