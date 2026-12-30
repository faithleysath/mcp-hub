import { MusicError } from "../errors";
import { z } from "zod";
import { neteasePlaybackEnabled } from "../../../shared/policy";
import { classify, playlistTagSchema } from "../constants";
import type { MusicApi } from "../ports";
import { endpoints, type Endpoint, type Input } from "./endpoints";
import { profile, guestName, type Device } from "./device";
import type { HttpTransport } from "./transport";
import { eapi } from "./crypto-eapi";
import { weapi } from "./crypto-weapi";

const token = z
  .string()
  .min(1)
  .max(16384)
  .regex(/^[!#$%&'*+\-.^_\x60|~a-zA-Z0-9=/:@?]+$/);
export const credentials = z.strictObject({
  MUSIC_U: token,
  __csrf: token.optional(),
  NMTID: token.optional(),
});
export type Credentials = z.infer<typeof credentials>;
type Visitor = { MUSIC_A?: string; NMTID?: string };
type Session = Credentials | Visitor;
export function readCookies(lines: string[], guest = false) {
  const result: Record<string, string> = {};
  for (const line of lines) {
    const pair = line.split(";", 1)[0]?.trim() ?? "",
      i = pair.indexOf("="),
      name = pair.slice(0, i);
    if (
      !(guest ? ["MUSIC_A", "NMTID"] : ["MUSIC_U", "__csrf", "NMTID"]).includes(
        name,
      )
    )
      continue;
    const value = pair.slice(i + 1);
    if (i < 1 || Object.hasOwn(result, name) || !token.safeParse(value).success)
      throw new MusicError("INVALID_COOKIE");
    result[name] = value;
  }
  return result;
}
const response = z.looseObject({
  code: z.number(),
  reason: z.union([z.string(), z.number()]).nullish(),
});
export function createProtocol(transport: HttpTransport, device: Device) {
  let visitor: Visitor = {},
    until = 0;
  async function send(
    endpoint: Endpoint,
    args: Input,
    session: Session,
    signal: AbortSignal,
  ) {
    if (!Object.hasOwn(endpoints, endpoint))
      throw new MusicError("INVALID_ENDPOINT");
    const spec = endpoints[endpoint];
    const authenticated = "MUSIC_U" in session;
    if ((spec.lane === "user") !== authenticated)
      throw new MusicError("WRONG_LANE");
    const csrf = "__csrf" in session ? (session.__csrf ?? "") : "";
    const id = String(args.id ?? "");
    if (spec.path.includes(":id") && !/^\d{1,24}$/.test(id))
      throw new MusicError("INVALID_ID");
    const path = "/api/" + spec.path.replace(":id", id);
    const info = profile(device, spec.android);
    const parts = spec.channel === "eapi" ? { ...info, ...session } : session;
    const cookie = Object.entries(parts)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => k + "=" + v)
      .join("; ");
    const payload =
      spec.channel === "eapi"
        ? eapi(path, {
            ...args,
            e_r: true,
            header: JSON.stringify({ ...info, ...session, csrf_token: csrf }),
          })
        : weapi({ ...args, csrf_token: csrf });
    signal.throwIfAborted();
    const reply = await transport.send(
      { endpoint, id, body: new URLSearchParams(payload).toString(), cookie },
      signal,
    );
    const parsed = response.safeParse(reply.data);
    if (!parsed.success) throw new MusicError("INVALID_RESPONSE");
    const data = parsed.data;
    if (endpoint !== "qrPoll" || ![800, 801, 802, 803].includes(data.code)) {
      const error = classify(200, data.code, data.reason ?? undefined);
      if (error) throw new MusicError(error);
    }
    return { data, cookies: reply.cookies };
  }
  const anon: MusicApi<"anon"> = {
    async request(endpoint, input, signal) {
      if (endpoints[endpoint].auth) throw new MusicError("INVALID_ENDPOINT");
      if (Date.now() >= until) {
        const { cookies } = await send(
          "register",
          { username: guestName(device.deviceId) },
          {},
          signal,
        );
        const { MUSIC_A, NMTID } = readCookies(cookies, true);
        if (!MUSIC_A) throw new MusicError("GUEST_UNAVAILABLE");
        visitor = { MUSIC_A, ...(NMTID ? { NMTID } : {}) };
        until = Date.now() + 300000;
      }
      return (await send(endpoint, input, visitor, signal)).data;
    },
  };
  function user(
    session: Credentials,
    beforeWrite: (signal: AbortSignal) => Promise<void>,
  ): MusicApi<"user"> {
    return {
      async request(endpoint, input, signal) {
        if (endpoints[endpoint].auth) throw new MusicError("INVALID_ENDPOINT");
        if (endpoint === "playback_url") {
          if (!neteasePlaybackEnabled)
            throw new MusicError("PLAYBACK_DISABLED");
          const ids = z
            .array(z.string().regex(/^\d{1,24}$/))
            .min(1)
            .max(5)
            .parse(input.ids);
          input = { ...input, ids: JSON.stringify(ids) };
        }
        if (endpoint === "tags")
          input = {
            ...input,
            tags: z.array(playlistTagSchema).max(3).parse(input.tags).join(";"),
          };
        if (endpoints[endpoint].write) await beforeWrite(signal);
        return (await send(endpoint, input, session, signal)).data;
      },
    };
  }
  return {
    anon,
    user,
    account: (
      endpoint: "qrStart" | "qrPoll" | "verify" | "refresh",
      args: Input,
      session: Credentials | null,
      signal: AbortSignal,
    ) => send(endpoint, args, session ?? {}, signal),
  };
}
export type AccountRequest = ReturnType<typeof createProtocol>["account"];
