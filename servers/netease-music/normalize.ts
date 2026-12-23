import {resourceIdPattern} from "../../shared/contracts";
import { z } from "zod";
import { Failure } from "./client.ts";
export const id = z
  .string()
  .regex(resourceIdPattern)
  .overwrite((v) => v.replace(/^0+(?=\d)/, ""));
export const count = z.int().nonnegative();
export const named = z.object({ id, name: z.string() });
export const song = named.extend({
  artists: z.array(named),
  album: named.nullable(),
  duration_ms: count.nullable(),
});
export const playlist = named.extend({ track_count: count.nullable() });
export const page = { next_offset: count.nullable() };

export function clip(s: string, n: number) {
  return Array.from(s.slice(0, 2 * n))
    .slice(0, n)
    .join("");
}
export function ref(v: any) {
  return { id: id.parse(String(v.id)), name: clip(v.name, 80) };
}
export function track(v: any) {
  const album = v.al ?? v.album;
  return {
    ...ref(v),
    artists: (v.ar ?? v.artists ?? []).map(ref),
    album: album ? ref(album) : null,
    duration_ms: v.dt ?? v.duration ?? null,
  };
}
export function list(v: any) {
  return { ...ref(v), track_count: v.trackCount ?? null };
}
export function ordered(ids: string[], rows: any[]) {
  const byId = new Map(rows.map((v) => [String(v.id), v]));
  return {
    songs: ids.filter((i) => byId.has(i)).map((i) => track(byId.get(i))),
    missing_ids: ids.filter((i) => !byId.has(i)),
  };
}
export function next(offset: number, size: number, total: number) {
  return size > 0 && offset + size < total ? offset + size : null;
}
export function lines(value?: string) {
  if (!value?.trim()) return [];
  return value.trimEnd().split(/\r?\n/);
}
export function ensureArray(value: any): any[] {
  if (!Array.isArray(value)) throw new Failure("Missing list in NetEase response; retry later");
  return value;
}
