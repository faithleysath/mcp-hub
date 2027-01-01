import { z } from "zod";
import type { Env } from "../env";
import { services } from "../../shared/services";
import { createAppAccountPort } from "../policy/app-accounts";
import {
  AppHttpError,
  type AppAccountProvider,
  type ProviderContext,
} from "../apps/provider";
import { tomatoRuntimeStub, type UserSessionPorts } from "./tomato/rpc-types";
import { encodeQrMatrix } from "../apps/qr-matrix";
import {
  DirectHttpTransport,
  validateUpstreamUrl,
  type TransportRequest,
  type TransportResponse,
} from "../../servers/tomato-novel/protocol/transport";
import {
  hasSessionCookie,
  jarToString,
  mergeSetCookieLines,
  parseCookieInput,
  type CookieJar,
} from "../../servers/tomato-novel/protocol/http-json";
import {
  asRecord,
  type JsonRecord,
} from "../../servers/tomato-novel/protocol/json";
type ModalJson = JsonRecord & { data: JsonRecord };

function toModalJson(value: unknown): ModalJson {
  const record = asRecord(value);
  return { ...record, data: asRecord(record.data) };
}

const UA_BROWSER =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const APPROVED_QR_REDIRECT_SUFFIXES = ["fanqienovel.com", "snssdk.com"];

const jarSchema = z.record(z.string(), z.string());
export function tomatoAccounts(env: Env) {
  return createAppAccountPort(env, "tomato-novel", {
    credentials: jarSchema,
    qr: z.object({ token: z.string().min(1), jar: jarSchema }),
  });
}
type Accounts = ReturnType<typeof tomatoAccounts>;
export function userSessionPorts(
  accounts: Accounts,
  epoch: number,
  open?: () => Awaited<ReturnType<Accounts["current"]>>,
) {
  let snapshot: ReturnType<Accounts["current"]> | undefined;
  function current() {
    if (!snapshot) {
      snapshot = open ? Promise.resolve(open()) : accounts.current(epoch);
      open = undefined;
    }
    return snapshot;
  }
  return {
    async getUserSession() {
      const live = await current();
      return {
        status: live ? "active" : "unbound",
        jar: live?.credentials ?? {},
        epoch,
      };
    },
    async applyUserSetCookies(lines, expected) {
      if (expected !== epoch || !lines.length) return;
      // Two concurrent reads can return disjoint cookie changes. Rebase only within this binding.
      for (let i = 0; i < 2; i++) {
        const live = await current();
        if (!live) return;
        const updated = await accounts.updateCredentials(live, {
          account_id: live.account.account_id!,
          display_name: live.account.display_name,
          credentials: mergeSetCookieLines(live.credentials, lines),
        });
        snapshot = undefined;
        if (updated) return;
      }
      throw Error("BINDING_CHANGED");
    },
    async markUserExpired(expected) {
      if (expected !== epoch) return;
      for (let i = 0; i < 2; i++) {
        const live = await current();
        snapshot = undefined;
        if (!live || (await accounts.invalidate(live))) return;
      }
      throw Error("BINDING_CHANGED");
    },
  } satisfies UserSessionPorts;
}

async function scheduled<T>(
  env: Env,
  task: (accounts: Accounts) => Promise<T>,
) {
  if (!env.TOMATO_RUNTIME)
    throw new AppHttpError(
      503,
      "STORAGE_UNAVAILABLE",
      "Account runtime unavailable",
      true,
    );
  let result: T | undefined;
  let failure: unknown;
  try {
    // Keep account I/O in the gateway while the DO owns the exclusive user lane.
    await tomatoRuntimeStub(env.TOMATO_RUNTIME).runAccount(async () => {
      try {
        result = await task(tomatoAccounts(env));
      } catch (e) {
        failure = e;
      }
    });
  } catch {
    throw new AppHttpError(429, "BUSY", "Account runtime busy", true, 3);
  }
  if (failure instanceof AppHttpError) throw failure;
  if (
    failure instanceof Error &&
    ["VAULT_UNAVAILABLE", "CREDENTIAL_UNAVAILABLE"].includes(failure.message)
  )
    throw new AppHttpError(
      503,
      "CREDENTIAL_VAULT_UNAVAILABLE",
      "Credential vault unavailable",
    );
  if (failure || result === undefined)
    throw new AppHttpError(
      502,
      "UPSTREAM_UNAVAILABLE",
      "Account request failed",
      true,
    );
  return result;
}
const transport = new DirectHttpTransport();
async function sendModal(
  method: "GET" | "POST",
  url: string,
  headers: Record<string, string>,
  jar: CookieJar,
  timeoutMs: number,
): Promise<Omit<TransportResponse, "json"> & { json: ModalJson }> {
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
  const res = await transport.send(req);
  mergeSetCookieLines(jar, res.setCookies);
  let json: ModalJson = { data: {} };
  try {
    if (res.body.byteLength) json = toModalJson(res.json());
  } catch {
    json = { data: {} };
  }
  return { ...res, json };
}

async function infoFor(jar: CookieJar) {
  // API-149
  const info = await sendModal(
    "GET",
    "https://fanqienovel.com/api/user/info/v2",
    {
      "User-Agent": UA_BROWSER,
      Accept: "application/json",
      Origin: "https://fanqienovel.com",
      Referer: "https://fanqienovel.com/",
    },
    jar,
    20_000,
  );

  const data = info.json.data;
  if (info.status !== 200 || info.json.code !== 0 || !(Number(data.id) > 1))
    return {
      expired: info.status === 401 || info.json.code === -1,
      identity: null,
    };
  return {
    identity: {
      account_id: String(data.id),
      display_name: String(data.name || data.screen_name || "").slice(0, 80),
      credentials: jar,
    },
  };
}
export function verifyTomato(env: Env) {
  return scheduled(env, async (accounts) => {
    const live = await accounts.current();
    if (live) {
      const { identity, expired } = await infoFor(live.credentials);
      if (identity) {
        if (!(await accounts.updateCredentials(live, identity, true)))
          throw Error("BINDING_CHANGED");
      } else if (expired) await accounts.invalidate(live);
      else throw Error("VERIFY_FAILED");
    }
    return accounts.status();
  });
}
export class TomatoAccountProvider implements AppAccountProvider {
  readonly slug = "tomato-novel";
  readonly appName = services.find((s) => s.slug === this.slug)!.account
    .appName;
  readonly upstreamLogout = true;
  async getStatus({ env }: ProviderContext) {
    return {
      account: await tomatoAccounts(env).status(),
      qr_poll_interval_ms: 2000,
      qr_ttl_ms: 55000,
      limits: { cookie_max_chars: 16384 },
    };
  }
  async startQr({ env, ownerHash }: ProviderContext) {
    return scheduled(env, async (accounts) => {
      const { attempt_id, url, expires_at } = await accounts.startQr(
        ownerHash,
        async () => {
          const now = Date.now();
          const jar: CookieJar = {};
          const baseHeaders = {
            "User-Agent": UA_BROWSER,
            Referer: "https://fanqienovel.com/main/writer/login",
          };
          await sendModal(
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
          // API-146
          const r = await sendModal(
            "GET",
            `https://fanqienovel.com/passport/web/get_qrcode/?${qs}`,
            baseHeaders,
            jar,
            20_000,
          );
          const d = r.json?.data;
          const payload =
            typeof d?.qrcode_index_url === "string" ? d.qrcode_index_url : "";

          if (r.status !== 200 || !d.token || !payload || d.captcha)
            throw Error("INVALID_QR");
          validateUpstreamUrl(payload);
          const expRaw = Number(d.expire_time ?? 0);
          const expMs =
            expRaw > 0
              ? expRaw < 1e12
                ? expRaw * 1000
                : expRaw
              : now + 55_000;
          const expiresAt = Math.min(expMs, now + 55_000);

          return {
            secret: { token: String(d.token), jar },
            url: payload,
            expiresAt,
          };
        },
        55000,
      );
      const matrix = encodeQrMatrix(url);
      return {
        attempt_id,
        expires_at,
        method: "qr" as const,
        status: "new" as const,
        size: matrix.length,
        matrix,
      };
    });
  }
  async pollQr({ env, ownerHash }: ProviderContext, id: string) {
    return scheduled(env, async (accounts) => {
      const dto = await accounts.pollQr(ownerHash, id, async (state) => {
        const qs = new URLSearchParams({
          passport_jssdk_version: "3.0.16",
          passport_jssdk_type: "normal",
          aid: "2503",
          language: "zh",
          account_sdk_source: "web",
          token: state.token,
          next: "https://fanqienovel.com/",
        });
        const r = await sendModal(
          "GET",
          `https://fanqienovel.com/passport/web/check_qrconnect/?${qs}`,
          {
            "User-Agent": UA_BROWSER,
            Referer: "https://fanqienovel.com/main/writer/login",
            Accept: "application/json",
          },
          state.jar,
          20_000,
        ).catch(() => null);

        if (!r) return { status: "new" };
        const d = r.json?.data;
        const upstreamStatus = String(d?.status || "");
        const redirectUrl = String(
          d?.redirect_url || r.headers.get("location") || "",
        );

        if (upstreamStatus === "expired") return { status: "expired" };
        if (upstreamStatus === "scanned")
          return { status: "scanned", secret: state };
        if (
          !redirectUrl &&
          upstreamStatus !== "confirmed" &&
          upstreamStatus !== "success"
        )
          return { status: "new", secret: state };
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
          const hopRes = await sendModal(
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
          if (
            hasSessionCookie(state.jar) &&
            ![301, 302, 303, 307, 308].includes(hopRes.status)
          )
            break;
          const loc = hopRes.headers.get("location");
          if (![301, 302, 303, 307, 308].includes(hopRes.status) || !loc) break;
          hopUrl = new URL(loc, u).toString();
        }

        const sessionKey = asRecord(d?.user_data).session_key;
        if (!hasSessionCookie(state.jar) && sessionKey)
          state.jar.sessionid = String(sessionKey);
        if (!hasSessionCookie(state.jar)) return { status: "failed" };
        if (!state.jar.passport_csrf_token) {
          await sendModal(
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

        const { identity } = await infoFor(state.jar);
        return identity
          ? { status: "confirmed", identity }
          : { status: "failed" };
      });
      if (!dto.expires_at)
        throw new AppHttpError(
          404,
          "ATTEMPT_NOT_FOUND",
          "QR attempt not found",
        );
      return dto.error_code === "SUPERSEDED_BY_NEWER_LOGIN"
        ? { ...dto, status: "expired" as const, error_code: null }
        : dto;
    });
  }
  async cancelQr({ env, ownerHash }: ProviderContext, id: string) {
    await tomatoAccounts(env).cancelQr(ownerHash, id);
  }
  async connectCookie({ env }: ProviderContext, header: string) {
    return scheduled(env, async (accounts) => {
      const ok = await accounts.connectCookie(async () => {
        let jar: CookieJar;
        try {
          jar = parseCookieInput(header);
        } catch {
          throw new AppHttpError(
            422,
            "CREDENTIAL_INVALID",
            "Cookie header format is invalid",
          );
        }
        const { identity } = await infoFor(jar);
        if (!identity)
          throw new AppHttpError(
            422,
            "CREDENTIAL_INVALID",
            "Upstream rejected this cookie",
          );
        if (!jar.passport_csrf_token)
          await sendModal(
            "GET",
            "https://fanqienovel.com/",
            { "User-Agent": UA_BROWSER, Referer: "https://fanqienovel.com/" },
            jar,
            15000,
          ).catch(() => null);
        return identity;
      });
      if (!ok) throw Error("BINDING_CHANGED");
      return accounts.status();
    });
  }
  verify({ env }: ProviderContext) {
    return verifyTomato(env);
  }
  async disconnect({ env }: ProviderContext, upstreamLogout: boolean) {
    return scheduled(env, async (accounts) => {
      let outcome: "confirmed" | "not_requested" | "unconfirmed" =
        "not_requested";
      if (upstreamLogout) {
        try {
          const jar = (await accounts.current())?.credentials;
          if (jar) {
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
              Cookie: jarToString(jar),
            };
            if (jar.passport_csrf_token)
              headers["x-tt-passport-csrf-token"] = jar.passport_csrf_token;
            const logoutRes = await transport.send({
              url: `https://fanqienovel.com/passport/web/logout/?${qs}`,
              method: "POST",
              headers,
              timeoutMs: 20_000,
              signal: AbortSignal.timeout(20_000),
            });
            // API-149
            const check = await sendModal(
              "GET",
              "https://fanqienovel.com/api/user/info/v2",
              { "User-Agent": UA_BROWSER, Accept: "application/json" },
              { ...jar },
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

      await accounts.disconnect();
      // Retire the pre-unification display mirror without touching library or archive data.
      await env.TOMATO_DB.prepare(
        "UPDATE tomato_app_state SET connected=0,session_status='unbound',account_id=NULL,display_name=NULL,connected_at=NULL,last_verified_at=NULL,last_error_code=NULL,shelf_fetched_at=NULL,progress_fetched_at=NULL,history_fetched_at=NULL,marks_fetched_at=NULL WHERE id=1",
      ).run();
      return { disconnected: true as const, upstream_logout: outcome };
    });
  }
}
function isApprovedRedirectHost(host: string): boolean {
  const h = host.toLowerCase();
  return APPROVED_QR_REDIRECT_SUFFIXES.some(
    (suffix) => h === suffix || h.endsWith("." + suffix),
  );
}
