import { MusicError } from "../errors";
import { z } from "zod";
import { playlistTagSchema, classify } from "../constants";
import type { MusicApi } from "../ports";
import { endpoints, type Endpoint, type Input } from "./endpoints";
import { profile, guestName, type Device } from "./device";
import type { HttpTransport } from "./transport";
import { eapi } from "./crypto-eapi";
import { weapi } from "./crypto-weapi";

export function checkEnvelope(
  raw: unknown,
  { qr = false, stringCode = false } = {},
): Record<string, unknown> & { code: number } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new MusicError("INVALID_RESPONSE");
  const data = raw as Record<string, unknown>;
  const code =
    stringCode && typeof data.code === "string" && /^-?\d+$/.test(data.code)
      ? Number(data.code)
      : data.code;
  if (
    typeof code !== "number" ||
    !(stringCode ? Number.isSafeInteger(code) : Number.isFinite(code))
  )
    throw new MusicError("INVALID_RESPONSE");
  if (
    !stringCode &&
    data.reason != null &&
    typeof data.reason !== "string" &&
    !Number.isFinite(data.reason)
  )
    throw new MusicError("INVALID_RESPONSE");
  if (!qr || ![800, 801, 802, 803].includes(code)) {
    const reason =
      typeof data.reason === "string" || typeof data.reason === "number"
        ? data.reason
        : undefined;
    const error = classify(200, code, reason);
    if (error) throw new MusicError(error, code);
  }
  return { ...data, code };
}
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
// Tool calls create separate protocol instances. Only anonymous registration is shared.
let guest:
  { deviceId: string; until: number; session: Promise<Visitor> } | undefined;
export function createProtocol(transport: HttpTransport, device: Device) {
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
    const recognition = endpoint === "fingerprint" || endpoint === "unifymatch";
    const info = profile(
      device,
      spec.android || (endpoint === "playback_url" && args.level === "vivid"),
    );
    const parts = spec.channel === "eapi" ? { ...info, ...session } : session;
    const cookie = Object.entries(parts)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => k + "=" + v)
      .join("; ");
    const body: Record<string, Input[string]> = { ...args, csrf_token: csrf };
    if (endpoint === "msgComments") delete body.id;
    const payload = recognition
      ? endpoint === "unifymatch"
        ? eapi(path, args)
        : Object.fromEntries(
            Object.entries(args).map(([k, v]) => [k, String(v)]),
          )
      : spec.channel === "eapi"
        ? eapi(path, {
            ...args,
            e_r: true,
            header: JSON.stringify({ ...info, ...session, csrf_token: csrf }),
          })
        : weapi(body);
    signal.throwIfAborted();
    const reply = await transport.send(
      {
        endpoint,
        id,
        body: new URLSearchParams(payload).toString(),
        cookie: recognition ? "" : cookie,
      },
      signal,
    );
    const data = checkEnvelope(reply.data, {
      qr: endpoint === "qrPoll",
      stringCode: endpoint === "intelligence",
    });
    return { data, cookies: reply.cookies };
  }
  async function register(): Promise<Visitor> {
    const { cookies } = await send(
      "register",
      { username: guestName(device.deviceId) },
      {},
      AbortSignal.timeout(10000),
    );
    const { MUSIC_A, NMTID } = readCookies(cookies, true);
    if (!MUSIC_A) throw new MusicError("GUEST_UNAVAILABLE");
    return { MUSIC_A, ...(NMTID ? { NMTID } : {}) };
  }
  const anon: MusicApi<"anon"> = {
    async request(endpoint, input, signal) {
      if (endpoints[endpoint].auth) throw new MusicError("INVALID_ENDPOINT");
      signal.throwIfAborted();
      if (endpoint === "fingerprint" || endpoint === "unifymatch")
        return (await send(endpoint, input, {}, signal)).data;
      if (
        !guest ||
        guest.deviceId !== device.deviceId ||
        Date.now() >= guest.until
      ) {
        const session = register();
        guest = {
          deviceId: device.deviceId,
          until: Date.now() + 300000,
          session,
        };
        session.catch(() => {
          if (guest?.session === session) guest = undefined;
        });
      }
      const current = guest;
      try {
        const visitor = await new Promise<Visitor>((resolve, reject) => {
          const abort = () => reject(signal.reason);
          signal.addEventListener("abort", abort, { once: true });
          current.session
            .then(resolve, reject)
            .finally(() => signal.removeEventListener("abort", abort));
        });
        return (await send(endpoint, input, visitor, signal)).data;
      } catch (error) {
        const expired =
          error instanceof MusicError && error.code === "AUTH_EXPIRED";
        if (guest === current && expired) guest = undefined;
        if (expired)
          throw new MusicError("GUEST_UNAVAILABLE", error.upstreamCode);
        throw error;
      }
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
