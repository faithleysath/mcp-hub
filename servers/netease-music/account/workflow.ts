import { MusicError } from "../errors";
import { z } from "zod";
import {
  credentials,
  readCookies,
  type Credentials,
  type AccountRequest,
} from "../protocol/lanes";
export const qr = z.strictObject({ key: z.string().min(1).max(512) });
export const accountSchemas = { credentials, qr };
const profile = z.object({
  userId: z
    .union([z.string().regex(/^[1-9]\d{0,23}$/), z.int().positive()])
    .transform(String),
  vipType: z.int().nullish(),
  nickname: z.string().max(256).nullable(),
});
function parse(values: unknown) {
  const result = credentials.safeParse(values);
  if (!result.success) throw new MusicError("INVALID_COOKIE");
  return result.data;
}
export const refreshDue = (last: number, now = Date.now()) =>
  now - last >= 12 * 3600000;
export function accountWorkflow(request: AccountRequest, signal: AbortSignal) {
  async function verify(session: Credentials) {
    const { data } = await request("verify", {}, session, signal);
    const result = profile.safeParse(data.profile);
    if (!result.success)
      throw new MusicError(
        data.profile === null ? "AUTH_EXPIRED" : "INVALID_RESPONSE",
      );
    return {
      credentials: session,
      account_id: result.data.userId,
      display_name: result.data.nickname,
      vip_type: result.data.vipType ?? null,
    };
  }
  async function startQr() {
    const { data } = await request("qrStart", { type: 1 }, null, signal);
    const result = qr.safeParse({ key: data.unikey });
    if (!result.success) throw new MusicError("QR_UNAVAILABLE");
    return {
      secret: result.data,
      url:
        "https://music.163.com/login?codekey=" +
        encodeURIComponent(result.data.key),
    };
  }
  async function pollQr(secret: z.infer<typeof qr>) {
    try {
      const { data, cookies } = await request(
        "qrPoll",
        { key: secret.key, type: 1 },
        null,
        signal,
      );
      switch (data.code) {
        case 800:
          return { status: "expired" } as const;
        case 801:
          return { status: "new" } as const;
        case 802:
          return { status: "scanned" } as const;
        case 803:
          return {
            status: "confirmed",
            identity: await verify(parse(readCookies(cookies))),
          } as const;
        default:
          return { status: "failed" } as const;
      }
    } catch (error) {
      if (
        error instanceof MusicError &&
        [
          "VERIFICATION_REQUIRED",
          "RISK_REJECTED",
          "INVALID_COOKIE",
          "AUTH_EXPIRED",
          "UPSTREAM_REJECTED",
        ].includes(error.code)
      )
        return { status: "failed" } as const;
      throw error;
    }
  }
  async function connectCookie(raw: string) {
    if (raw.length < 20 || raw.length > 16384 || /[\r\n\0]/.test(raw))
      throw new MusicError("INVALID_COOKIE");
    return verify(parse(readCookies(raw.split(";"))));
  }
  async function refresh(session: Credentials) {
    const { data, cookies } = await request("refresh", {}, session, signal);
    const next = readCookies(cookies);
    if (
      String(data.bizCode) !== "200" ||
      !next.MUSIC_U ||
      next.MUSIC_U === session.MUSIC_U
    )
      throw new MusicError("REFRESH_FAILED");
    return verify(parse({ ...session, ...next }));
  }
  return { startQr, pollQr, connectCookie, refresh, verify };
}
