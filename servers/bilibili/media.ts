import { createServer } from "node:http";
import { z } from "zod";
import { mediaTools } from "./tools";
import { resolve } from "./resolve";
import { Busy, Invalid, MiB, Reader, dash, type Page } from "./stream";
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
export async function transcript(r: Reader, p: Page, a: any) {
  const { start, source } = a,
    language = a.language === "auto" ? "zh" : a.language,
    end = Math.min(start + a.duration, p.duration);
  if (source !== "asr") {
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
    if (source === "subtitle") return { code: "NOT_FOUND" };
  }
  if (Date.now() + 1500 >= r.deadline) throw new Busy();
  return {
    source: "asr",
    video: p.bvid,
    part: p.part,
    cid: p.cid,
    title: p.title,
    duration: p.duration,
    language: a.language,
    start,
    end,
  };
}
export const schemas = {
  overview: mediaTools.overview.inputSchemaObj,
  frames: mediaTools.frames.inputSchemaObj,
  transcript: mediaTools.transcript.inputSchemaObj,
  audio: z.strictObject({
    video: z.string().regex(/^(BV[0-9A-Za-z]{10}|av[1-9]\d{0,23})$/),
    part: mediaTools.transcript.inputSchemaObj.shape.part.unwrap(),
    start: z.int().min(0).max(3599).multipleOf(60),
  }),
};
async function processTask(tool: keyof typeof schemas, a: any) {
  const r = new Reader(Date.now() + (tool === "overview" ? 14000 : 20000));
  const p = await page(r, a);
  if (p.duration > (tool === "overview" ? 7200 : 3600) || a.start >= p.duration)
    throw new Invalid();
  if (tool === "audio") {
    r.remaining = 4 * MiB;
    return dash(r, p, [a.start]);
  }
  if (tool === "transcript") return transcript(r, p, a);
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
const jobs = new Map<string, Promise<any>>();
let tail = Promise.resolve();
export function mediaServer() {
  const ready = init();
  return createServer(async (req, res) => {
    try {
      await ready;
      if ((req.url === "/health" || req.url === "/internal/health") && req.method === "GET")
        return res.end('{"ok":true}');
      if (
        req.method !== "POST" ||
        !["/internal/audio", "/internal/media"].includes(req.url ?? "")
      )
        return res.writeHead(404).end();
      const audio = req.url === "/internal/audio";
      let size = 0;
      const chunks: Buffer[] = [];
      for await (const c of req) {
        if ((size += c.length) > 65536) throw new Invalid();
        chunks.push(c);
      }
      const body = JSON.parse(Buffer.concat(chunks).toString());
      const tool = audio ? "audio" : body.tool;
      if (!audio && !["overview", "frames", "transcript"].includes(tool))
        throw new Invalid();
      const parsed = schemas[tool as keyof typeof schemas].safeParse(
        audio ? body : body.args,
      );
      if (!parsed.success) throw new Invalid();
      const key = JSON.stringify([tool, parsed.data]);
      let job = jobs.get(key);
      if (!job) {
        if (jobs.size >= 3) throw new Busy();
        const expires = Date.now() + 21000;
        job = tail
          .then(() => {
            if (Date.now() >= expires) throw new Busy();
            return processTask(tool, parsed.data);
          })
          .finally(() => jobs.delete(key));
        jobs.set(key, job);
        tail = job.then(
          () => {},
          () => {},
        );
      }
      const result = await job;
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Content-Type", audio ? "audio/mpeg" : "application/json");
      res.end(audio ? result : JSON.stringify(result));
    } catch (e) {
      res
        .writeHead(e instanceof Busy ? 429 : e instanceof Invalid ? 400 : 502)
        .end();
    }
  });
}
