import { z } from "zod";
import type { Env } from "../env";
import { boundedBody, TooLarge } from "../../shared/crypto";
import {
  accountSchema,
  statusSchema,
  qrStartSchema,
  qrPollSchema,
  challengeSchema,
  disconnectSchema,
  smsSchema,
  appPollBodySchema,
  appStartBodySchema,
  appSubmitBodySchema,
} from "../../shared/app-accounts";
import {
  AppHttpError,
  loginMethods,
  type AppAccountProvider,
  type ProviderContext,
} from "./provider";

type SessionUser = { hash: string };

const BASE_RE =
  /^\/api\/me\/apps\/([a-z0-9-]{2,40})(?:\/(status|start|poll|submit|verify))?$/;

async function parseJsonBody(r: Request, max = 32768): Promise<unknown> {
  const bytes = await boundedBody(r, max);
  if (!bytes.length) return {};
  try {
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new AppHttpError(
      400,
      "INVALID_INPUT",
      "Request body must be valid JSON",
    );
  }
}

function json(
  data: unknown,
  status = 200,
  extraHeaders?: Record<string, string>,
) {
  const headers = new Headers({
    "Content-Type": "application/json",
    "Cache-Control": "private, no-store",
    ...extraHeaders,
  });
  return new Response(JSON.stringify(data), { status, headers });
}

function errorJson(e: AppHttpError) {
  return json(
    { error: { code: e.code, message: e.message, retryable: e.retryable } },
    e.status,
    e.retryAfterSec !== undefined
      ? { "Retry-After": String(e.retryAfterSec) }
      : undefined,
  );
}

export async function appAccountHttp(
  r: Request,
  env: Env,
  user: SessionUser,
  providers: Record<string, AppAccountProvider>,
): Promise<Response> {
  try {
    const url = new URL(r.url);
    const m = BASE_RE.exec(url.pathname);
    if (!m) {
      if (url.pathname.startsWith("/api/me/apps"))
        throw new AppHttpError(
          404,
          "UNKNOWN_PROVIDER",
          "App provider not found",
        );
      throw new AppHttpError(404, "UNKNOWN_PROVIDER", "Route not found");
    }
    const slug = m[1]!;
    const segment = m[2] ?? "";
    const provider = providers[slug];
    if (!provider || provider.slug !== slug)
      throw new AppHttpError(404, "UNKNOWN_PROVIDER", "App provider not found");
    const ctx: ProviderContext = {
      env,
      ownerHash: user.hash,
      signal: AbortSignal.any([r.signal, AbortSignal.timeout(60_000)]),
    };

    const methods = loginMethods(provider);
    const status = async () =>
      json(
        statusSchema.parse({
          ...(await provider.getStatus(ctx)),
          methods,
          slug,
          app_name: provider.appName,
          upstream_logout: !!provider.upstreamLogout,
        }),
      );
    const method = r.method;
    if (!segment) {
      if (method === "GET") return await status();
      if (method === "DELETE") {
        const v = url.searchParams.get("upstream_logout");
        if (v !== null && v !== "true" && v !== "false")
          throw new AppHttpError(
            400,
            "INVALID_INPUT",
            "upstream_logout must be true or false",
          );
        if (v === "true" && !provider.upstreamLogout)
          throw new AppHttpError(
            400,
            "INVALID_INPUT",
            "Upstream logout is unavailable",
          );
        return json(
          disconnectSchema.parse(await provider.disconnect(ctx, v === "true")),
        );
      }
      return allow(["GET", "DELETE"], 405);
    }
    if (segment === "status") {
      if (method !== "GET") return allow(["GET"], 405);
      return await status();
    }
    if (segment === "start") {
      if (method !== "POST") return allow(["POST"], 405);
      const parsed = appStartBodySchema.safeParse(await parseJsonBody(r));
      if (!parsed.success)
        throw new AppHttpError(400, "INVALID_INPUT", "Invalid start request");
      const { method: loginMethod } = parsed.data;
      if (!methods.includes(loginMethod))
        throw new AppHttpError(
          501,
          "LOGIN_METHOD_UNSUPPORTED",
          "Login method is not enabled for this app",
        );
      if (loginMethod === "qr") {
        if (!provider.startQr)
          throw new AppHttpError(
            501,
            "LOGIN_METHOD_UNSUPPORTED",
            "QR login is not supported",
          );
        return json(qrStartSchema.parse(await provider.startQr(ctx)));
      }
      if (loginMethod === "sms") {
        if (!provider.sendSms)
          throw new AppHttpError(
            501,
            "LOGIN_METHOD_UNSUPPORTED",
            "SMS login is not supported",
          );
        if (!parsed.data.phone)
          throw new AppHttpError(400, "INVALID_INPUT", "phone is required");
        return json(
          smsSchema.parse(
            await provider.sendSms(ctx, {
              phone: parsed.data.phone,
              area_code: parsed.data.area_code,
            }),
          ),
        );
      }
      throw new AppHttpError(
        400,
        "INVALID_INPUT",
        "Submit credentials via the submit endpoint",
      );
    }
    if (segment === "poll") {
      if (!methods.includes("qr"))
        throw new AppHttpError(
          501,
          "LOGIN_METHOD_UNSUPPORTED",
          "QR login is not supported",
        );
      if (method === "POST") {
        const parsed = appPollBodySchema.safeParse(await parseJsonBody(r));
        if (!parsed.success || !provider.pollQr)
          throw new AppHttpError(400, "INVALID_INPUT", "Invalid poll request");
        return json(
          qrPollSchema.parse(
            await provider.pollQr(ctx, parsed.data.attempt_id),
          ),
        );
      }
      if (method === "DELETE") {
        const attemptId = url.searchParams.get("attempt_id") ?? "";
        if (!attemptId || !provider.cancelQr)
          throw new AppHttpError(
            400,
            "INVALID_INPUT",
            "attempt_id is required",
          );
        await provider.cancelQr(ctx, attemptId);
        return json({ cancelled: true });
      }
      return allow(["POST", "DELETE"], 405);
    }
    if (segment === "submit") {
      if (method !== "POST") return allow(["POST"], 405);
      const raw = (await parseJsonBody(r)) as Record<string, unknown>;
      const parsed = appSubmitBodySchema.safeParse(raw);
      if (!parsed.success)
        throw new AppHttpError(400, "INVALID_INPUT", "Invalid submit request");
      const { method: loginMethod } = parsed.data;
      if (!methods.includes(loginMethod))
        throw new AppHttpError(
          501,
          "LOGIN_METHOD_UNSUPPORTED",
          "Login method is not enabled for this app",
        );
      if (loginMethod === "cookie") {
        if (!provider.connectCookie || !parsed.data.cookie)
          throw new AppHttpError(400, "INVALID_INPUT", "cookie is required");
        const account = await provider.connectCookie(ctx, parsed.data.cookie);
        return json(challengeSchema.parse({ status: "connected", account }));
      }
      if (loginMethod === "password") {
        if (!provider.passwordLogin)
          throw new AppHttpError(
            501,
            "LOGIN_METHOD_UNSUPPORTED",
            "Password login is not supported",
          );
        if (!parsed.data.username || !parsed.data.password)
          throw new AppHttpError(
            400,
            "INVALID_INPUT",
            "username and password are required",
          );
        return json(
          challengeSchema.parse(
            await provider.passwordLogin(ctx, {
              username: parsed.data.username,
              password: parsed.data.password,
              ...(parsed.data.challenge_id
                ? { challenge_id: parsed.data.challenge_id }
                : {}),
              ...(parsed.data.captcha_text
                ? { captcha_text: parsed.data.captcha_text }
                : {}),
            }),
          ),
        );
      }
      if (loginMethod === "sms") {
        if (!provider.verifySms)
          throw new AppHttpError(
            501,
            "LOGIN_METHOD_UNSUPPORTED",
            "SMS login is not supported",
          );
        if (
          !parsed.data.challenge_id ||
          !parsed.data.phone ||
          !parsed.data.code
        )
          throw new AppHttpError(
            400,
            "INVALID_INPUT",
            "SMS challenge fields are required",
          );
        return json(
          challengeSchema.parse(
            await provider.verifySms(ctx, {
              challenge_id: parsed.data.challenge_id,
              phone: parsed.data.phone,
              code: parsed.data.code,
            }),
          ),
        );
      }
      throw new AppHttpError(400, "INVALID_INPUT", "Unsupported submit method");
    }
    if (segment === "verify") {
      if (method !== "POST") return allow(["POST"], 405);
      await parseJsonBody(r);
      return json({ account: accountSchema.parse(await provider.verify(ctx)) });
    }
    throw new AppHttpError(404, "UNKNOWN_PROVIDER", "Unknown account route");
  } catch (e) {
    if (e instanceof AppHttpError) return errorJson(e);
    if (e instanceof TooLarge)
      return errorJson(
        new AppHttpError(413, "PAYLOAD_TOO_LARGE", "Request body is too large"),
      );
    if (e instanceof z.ZodError)
      return errorJson(
        new AppHttpError(502, "INVALID_RESPONSE", "Invalid account response"),
      );
    return errorJson(
      new AppHttpError(
        503,
        "STORAGE_UNAVAILABLE",
        "Account service is temporarily unavailable",
        true,
      ),
    );
  }
}

function allow(methods: string[], status: number) {
  return new Response(null, { status, headers: { Allow: methods.join(", ") } });
}

export function isAppAccountsPath(pathname: string): boolean {
  return /^\/api\/me\/apps(?:\/[a-z0-9-]{2,40})?(?:\/(?:status|start|poll|submit|verify))?$/.test(
    pathname,
  );
}
