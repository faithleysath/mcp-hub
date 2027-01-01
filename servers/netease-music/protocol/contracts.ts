import { z } from "zod";
import { resourceId as id } from "../../../shared/contracts";
import { classify } from "../constants";
import { MusicError } from "../errors";

export const envelope = z.looseObject({
  code: z.number(),
  reason: z.union([z.string(), z.number()]).nullish(),
});
const intelligent = z.looseObject({
  code: z.union([z.int(), z.string().regex(/^-?\d+$/)]),
  reason: z.unknown().optional(),
});
function parse<S extends z.ZodType>(schema: S, value: unknown) {
  const result = schema.safeParse(value);
  if (!result.success) throw new MusicError("INVALID_RESPONSE");
  return result.data;
}
// Classify refusals before looking for success-only members. QR polling has its own state codes.
export function decodeEnvelope(
  schema: typeof envelope | typeof intelligent,
  raw: unknown,
  qr = false,
): Record<string, unknown> & { code: number } {
  const data = parse(schema, raw);
  const code = typeof data.code === "string" ? Number(data.code) : data.code;
  if (typeof data.code === "string" && !Number.isSafeInteger(code))
    throw new MusicError("INVALID_RESPONSE");
  if (!qr || ![800, 801, 802, 803].includes(code)) {
    const reason =
      typeof data.reason === "string" || typeof data.reason === "number"
        ? data.reason
        : undefined;
    const error = classify(200, code, reason);
    if (error) throw new MusicError(error, code);
  }
  return Object.assign(data, { code });
}
const member = z.looseObject({ id });
const identity = member.extend({
  userId: id.optional(),
  creator: z.looseObject({ userId: id.optional() }).nullish(),
});
function checkIdentity(p: z.infer<typeof identity>, requested: string) {
  if (
    String(p.id) !== requested ||
    (p.userId !== undefined &&
      p.creator?.userId !== undefined &&
      String(p.userId) !== String(p.creator.userId))
  )
    throw new MusicError("INVALID_RESPONSE");
}
const metadataPayload = z.object({
  playlist: identity.extend({ trackCount: z.int().nonnegative() }),
});
const playlistPayload = z.object({
  playlist: metadataPayload.shape.playlist.extend({
    trackIds: z.array(member.extend({ at: z.int().nullish() })),
  }),
});
export const playlistContract = {
  envelope,
  wire: envelope.extend({ ...playlistPayload.shape, code: z.literal(200) }),
  metadataWire: envelope.extend({
    ...metadataPayload.shape,
    code: z.literal(200),
  }),
  decodeMetadata(raw: unknown, requested: string) {
    const { playlist } = parse(metadataPayload, raw);
    checkIdentity(playlist, requested);
    return playlist;
  },
  decode(raw: unknown, requested: string) {
    const { playlist: p } = parse(playlistPayload, raw);
    checkIdentity(p, requested);
    const rows = p.trackIds.map((x) => ({
      id: String(x.id),
      added_at: x.at ?? null,
    }));
    if (
      rows.length !== p.trackCount ||
      new Set(rows.map((x) => x.id)).size !== rows.length
    )
      throw new MusicError("INCOMPLETE_PLAYLIST");
    return { ...p, rows };
  },
};
const ownerPayload = z.object({
  playlist: z.union([
    identity.required({ userId: true }),
    identity.extend({ creator: z.looseObject({ userId: id }) }),
  ]),
});
export const privatePlaylistContract = {
  ...playlistContract,
  ownerWire: envelope.extend({ ...ownerPayload.shape, code: z.literal(200) }),
  decodeOwner(raw: unknown, requested: string) {
    const { playlist } = parse(ownerPayload, raw);
    checkIdentity(playlist, requested);
    return String(playlist.userId ?? playlist.creator?.userId);
  },
};
const trackPayload = z.object({
  songs: z.array(member),
  privileges: z.array(member).nullish(),
});
export const tracksContract = {
  envelope,
  wire: envelope.extend({ ...trackPayload.shape, code: z.literal(200) }),
  decode(raw: unknown, ids: readonly string[]) {
    const { songs, privileges } = parse(trackPayload, raw);
    const remaining = new Set(ids);
    const rights = new Map(privileges?.map((v) => [String(v.id), v]));
    return songs.map((song) => {
      const key = String(song.id);
      if (!remaining.delete(key)) throw new MusicError("INVALID_RESPONSE");
      return { ...song, id: key, privilege: rights.get(key) ?? song.privilege };
    });
  },
};
const info = z.looseObject({ id: id.optional(), songId: id.optional() });
const list = z.array(info.extend({ songInfo: info.nullish() }).nullable());
const intelligentPayload = z.object({
  data: z.union([list, z.object({ list }), z.object({ songs: list })]),
});
export const intelligenceContract = {
  envelope: intelligent,
  wire: intelligent.extend({
    ...intelligentPayload.shape,
    code: z.union([z.literal(200), z.string().regex(/^0*200$/)]),
  }),
  decode(raw: unknown) {
    const { data } = parse(intelligentPayload, raw);
    const rows = Array.isArray(data)
      ? data
      : "list" in data
        ? data.list
        : data.songs;
    return rows.flatMap((row) => {
      if (!row) return [];
      const song = row.songInfo ?? row;
      const key = song.id ?? song.songId ?? row.songId ?? row.id;
      if (key === undefined && row.songInfo === null) return [];
      if (key === undefined) throw new MusicError("INVALID_RESPONSE");
      return [
        { song: { ...song, id: String(key) }, recommended: row.recommended },
      ];
    });
  },
};
