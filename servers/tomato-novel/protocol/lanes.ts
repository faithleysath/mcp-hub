import { TomatoError } from "../errors";
import { asRecord } from "./json";
import { b64decode } from "./crypto";
import {
  commonQuery,
  encodeQueryWaylon,
  goEncodePairs,
  j3Bag,
  reading724,
  UA_BROWSER,
  UA_CRONET_J3,
  type RuntimeDevice,
} from "./device";
import {
  mergeSetCookieLines,
  jarToString,
  hasSessionCookie,
  type CookieJar,
} from "./http-json";
import { signFourGod, signNewGen } from "./sign";
import type { HttpTransport, TransportResponse } from "./transport";

const publicBrand: unique symbol = Symbol("tomato.publicLane");
const userBrand: unique symbol = Symbol("tomato.userLane");

export type PublicLane = {
  readonly [publicBrand]: true;
  readonly kind: "public";
  readonly deviceProfile: "maicy" | "j3";
  readonly deviceCookieMode: "none" | "install_id" | "store_region_install_id";
};

export type UserLane = {
  readonly [userBrand]: true;
  readonly kind: "user";
  readonly credentialEpoch: number;
};

export function makePublicLane(
  profile: "maicy" | "j3",
  cookieMode: PublicLane["deviceCookieMode"],
): PublicLane {
  return {
    [publicBrand]: true,
    kind: "public",
    deviceProfile: profile,
    deviceCookieMode: cookieMode,
  };
}

export function makeUserLaneFromSession(
  session: { status: string; jar: CookieJar; epoch: number } | null,
): UserLane {
  if (
    !session ||
    session.status !== "active" ||
    !Object.keys(session.jar).length ||
    !hasSessionCookie(session.jar)
  )
    throw new TomatoError(
      "TOOL_NOT_ALLOWED",
      "Connect tomato-novel account at https://mcp.isok.dev/servers/tomato-novel",
      { reason: "connect", retryable: false },
    );
  return {
    [userBrand]: true,
    kind: "user",
    credentialEpoch: session.epoch,
  };
}

export type LaneCallSpec = {
  apiId: string;
  lane: "public" | "user";
  host: string;
  path: string;
  method?: "GET" | "POST";
  bag?: "reading724" | "appRpc" | "waylonCommon" | "j3" | "raw";
  query?: Record<string, unknown>;
  rawQuery?: string;
  queryOrder?: "sorted" | "waylon" | "urlsearch";
  bodyObj?: unknown;
  bodyText?: string;
  bodyB64?: string | undefined;
  sign?: "maicy" | "j3" | "none";
  deviceKind?: "maicy" | "j3";
  cookieMode?: PublicLane["deviceCookieMode"];
  csrf?: boolean;
  web?: boolean;
  headers?: Record<string, string>;
  timeoutMs?: number;
  exclusive?: boolean;
  pacingMs?: number;
  device?: RuntimeDevice;
};

export type LaneReply = {
  apiId: string;
  status: number;
  headers: Headers;
  body: Uint8Array;
  text: string;
  json: unknown;
  code: number | string | null;
  durationMs: number;
  traceLabel: string;
};

export type LaneRuntimePorts = {
  transport: HttpTransport;
  getDevice: (
    kind: "maicy" | "j3",
    signal: AbortSignal,
  ) => Promise<RuntimeDevice>;
  rotateDevice?: (
    kind: "maicy" | "j3",
    slot: number,
    reason: string,
  ) => Promise<void>;
  getUserSession?: () => Promise<{
    status: string;
    jar: CookieJar;
    epoch: number;
  } | null>;
  saveUserJar?: (jar: CookieJar, epoch: number) => Promise<void>;
  applyUserSetCookies?: (setCookies: string[], epoch: number) => Promise<void>;
  markUserExpired?: (epoch: number) => Promise<void>;
  laneGate?: (
    lane: "public" | "user",
    pacingMs: number,
    fn: () => Promise<TransportResponse>,
    exclusive: boolean,
    signal: AbortSignal,
  ) => Promise<TransportResponse>;
};

const FORBIDDEN_PUBLIC_COOKIE =
  /(?:^|;\s*)(?:sessionid|sessionid_ss|sid_tt|passport_csrf_token)=/i;

export function assertPublicCookieSafe(cookieHeader: string): void {
  if (FORBIDDEN_PUBLIC_COOKIE.test(cookieHeader))
    throw new TomatoError("TOOL_NOT_ALLOWED", "Public lane cookie rejected");
}

export function buildPublicCookieHeader(
  cookieMode: PublicLane["deviceCookieMode"],
  installId: string,
): string | null {
  if (cookieMode === "none") return null;
  const c =
    cookieMode === "install_id"
      ? `install_id=${installId}`
      : `store-region=cn-zj; store-region-src=did; install_id=${installId}`;
  assertPublicCookieSafe(c);
  return c;
}

function defaultMaicyHeaders(
  url: string,
  bodyBytes: Uint8Array | null,
  dev: RuntimeDevice,
  extra: Record<string, string>,
): Record<string, string> {
  const sig = signFourGod(url, bodyBytes, dev, { profile: "maicy" });
  const headers: Record<string, string> = {
    "User-Agent": "com.dragon.read",
    ...sig,
    ...extra,
  };
  for (const k of Object.keys(headers))
    if (k.toLowerCase() === "x-ss-req-ticket" && k !== "x-ss-req-ticket")
      delete headers[k];
  if (
    bodyBytes &&
    !Object.keys(headers).some((k) => k.toLowerCase() === "content-type")
  )
    headers["Content-Type"] = "application/json; charset=utf-8";
  return headers;
}

export async function executeLaneCall(
  spec: LaneCallSpec,
  ports: LaneRuntimePorts,
  signal: AbortSignal,
  publicLane: PublicLane,
): Promise<LaneReply> {
  if (publicLane.kind !== "public" || spec.lane !== publicLane.kind)
    throw new TomatoError("TOOL_NOT_ALLOWED", "Lane mismatch");
  return runOnLane(publicLane, spec, ports, signal);
}

export async function executeUserLaneCall(
  spec: LaneCallSpec,
  ports: LaneRuntimePorts,
  signal: AbortSignal,
): Promise<LaneReply> {
  if (spec.lane !== "user")
    throw new TomatoError("TOOL_NOT_ALLOWED", "Expected user lane spec");
  const session = ports.getUserSession ? await ports.getUserSession() : null;
  const lane = makeUserLaneFromSession(session);
  return runOnLane(lane, spec, ports, signal);
}

async function runOnLane(
  lane: PublicLane | UserLane,
  spec: LaneCallSpec,
  ports: LaneRuntimePorts,
  signal: AbortSignal,
): Promise<LaneReply> {
  const t0 = Date.now();
  const method = spec.method ?? "GET";
  const kind =
    spec.deviceKind ??
    (spec.sign === "j3" || spec.bag === "j3" ? "j3" : "maicy");
  const dev = spec.device ?? (await ports.getDevice(kind, signal));
  const stringBag = (q: Record<string, unknown>) => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(q))
      if (v !== undefined && v !== null) out[k] = v;
    return out;
  };

  let bodyBytes: Uint8Array | undefined;
  if (spec.bodyB64 !== undefined) bodyBytes = b64decode(spec.bodyB64);
  else if (spec.bodyText !== undefined)
    bodyBytes = new TextEncoder().encode(spec.bodyText);
  else if (spec.bodyObj !== undefined)
    bodyBytes = new TextEncoder().encode(JSON.stringify(spec.bodyObj));

  let url = "";
  let headers: Record<string, string> = {};
  const extraHeaders = { ...(spec.headers ?? {}) };
  for (const k of Object.keys(extraHeaders))
    if (k.toLowerCase() === "cookie") delete extraHeaders[k];

  if (spec.sign === "j3") {
    const q = j3Bag(dev, stringBag(spec.query ?? {})) as Record<string, string>;
    const tmp = `${spec.host}${spec.path}?${new URLSearchParams(q).toString()}`;
    const signed = signNewGen(tmp, bodyBytes ?? null, dev, {
      versionName: dev.version_name || q.version_name,
    });
    url = signed.url;
    headers = { ...signed.headers, ...extraHeaders };
    headers["User-Agent"] =
      extraHeaders["User-Agent"] ??
      extraHeaders["user-agent"] ??
      UA_CRONET_J3(dev);
  } else {
    let qs = spec.rawQuery;
    if (qs === undefined) {
      if (spec.bag === "reading724") {
        const q = reading724(dev, stringBag(spec.query ?? {}));
        qs = goEncodePairs(Object.entries(q), true);
      } else if (spec.bag === "appRpc") {
        const q = {
          aid: "1967",
          app_name: "novelapp",
          device_platform: "android",
          version_code: "73932",
          version_name: "7.3.9.32",
          device_id: dev.device_id,
          iid: dev.install_id,
          ...stringBag(spec.query ?? {}),
        };
        qs = encodeQueryWaylon(q);
      } else if (spec.bag === "waylonCommon") {
        const q = {
          ...commonQuery(dev, Date.now()),
          ...stringBag(spec.query ?? {}),
        };
        qs = encodeQueryWaylon(q);
      } else if (spec.queryOrder === "urlsearch" || spec.bag === "raw") {
        const q = stringBag(spec.query ?? {});
        qs = new URLSearchParams(
          Object.entries(q).map(([k, v]) => [k, String(v)]),
        ).toString();
      } else {
        qs = goEncodePairs(Object.entries(stringBag(spec.query ?? {})), true);
      }
    }
    url = `${spec.host}${spec.path}${qs ? "?" + qs : ""}`;
    if (spec.sign === "maicy") {
      const ua =
        spec.bag === "appRpc" || spec.bag === "waylonCommon"
          ? "com.dragon.read"
          : "com.dragon.read";
      headers = defaultMaicyHeaders(url, bodyBytes ?? null, dev, {
        "User-Agent": ua,
        ...extraHeaders,
      });
    } else {
      headers = {
        "User-Agent": spec.web ? UA_BROWSER : "com.dragon.read",
        ...extraHeaders,
      };
      if (
        bodyBytes &&
        !Object.keys(headers).some((k) => k.toLowerCase() === "content-type")
      )
        headers["Content-Type"] = "application/json; charset=utf-8";
    }
  }

  if (lane.kind === "public") {
    const ck = buildPublicCookieHeader(
      spec.cookieMode ?? publicLaneCookieDefault(lane, spec),
      dev.install_id,
    );
    if (ck) headers["Cookie"] = ck;
    else delete headers["Cookie"];
    assertPublicCookieSafe(headers["Cookie"] ?? "");
  }

  const responseCode = (r: TransportResponse): number | string | null => {
    try {
      const j = asRecord(r.json());
      if (typeof j.code === "number" || typeof j.code === "string")
        return j.code;
      if (typeof j.code_i32 === "number") return j.code_i32;
    } catch {
      // Non-JSON response.
    }
    return null;
  };

  const defaultPacing = spec.pacingMs ?? (lane.kind === "user" ? 450 : 350);
  const doHttp = async (): Promise<TransportResponse> => {
    let activeSession: {
      status: string;
      jar: CookieJar;
      epoch: number;
    } | null = null;
    if (lane.kind === "user") {
      activeSession = ports.getUserSession
        ? await ports.getUserSession()
        : null;
      if (
        makeUserLaneFromSession(activeSession).credentialEpoch !==
        lane.credentialEpoch
      )
        throw new TomatoError("TOOL_NOT_ALLOWED", "Account session changed");
      const u = new URL(url);
      headers["Cookie"] = jarToString(activeSession!.jar);
      if (spec.web) {
        headers["Origin"] = headers["Origin"] ?? "https://fanqienovel.com";
        headers["Referer"] = headers["Referer"] ?? "https://fanqienovel.com/";
      }
      if (
        spec.csrf &&
        u.hostname.toLowerCase() === "fanqienovel.com" &&
        activeSession!.jar.passport_csrf_token
      )
        headers["x-tt-passport-csrf-token"] =
          activeSession!.jar.passport_csrf_token;
    }
    const r = await ports.transport.send({
      url,
      method,
      headers,
      body: bodyBytes,
      timeoutMs: spec.timeoutMs ?? 15_000,
      signal,
    });
    const rCode = lane.kind === "user" ? responseCode(r) : null;
    if (
      lane.kind === "user" &&
      (r.status === 401 || Number(rCode) === 103006)
    ) {
      if (ports.markUserExpired)
        await ports.markUserExpired(
          activeSession?.epoch ?? lane.credentialEpoch,
        );
      throw new TomatoError(
        "TOOL_NOT_ALLOWED",
        "Tomato account session expired; reconnect the account",
        {
          reason: "expired",
          retryable: false,
          httpStatus: r.status,
          upstreamCode: rCode ?? undefined,
        },
      );
    }
    if (activeSession && r.setCookies.length) {
      if (ports.applyUserSetCookies)
        await ports.applyUserSetCookies(r.setCookies, activeSession.epoch);
      else if (ports.saveUserJar)
        await ports.saveUserJar(
          mergeSetCookieLines({ ...activeSession.jar }, r.setCookies),
          activeSession.epoch,
        );
    }
    return r;
  };

  let res: TransportResponse;
  try {
    res = ports.laneGate
      ? await ports.laneGate(
          lane.kind,
          defaultPacing,
          doHttp,
          spec.exclusive ?? false,
          signal,
        )
      : await doHttp();
  } catch (e) {
    if (e instanceof TomatoError) {
      e.opts.trace = [...(e.opts.trace ?? []), `${spec.apiId}:${e.code}`];
      throw e;
    }
    throw new TomatoError("REQUEST_FAILED", "Upstream network error", {
      retryable: true,
      trace: [`${spec.apiId}:NETWORK`],
    });
  }

  let json: unknown = null;
  const text = res.text();
  if (text) {
    try {
      json = res.json();
    } catch {
      json = null;
    }
  }
  const jsonRecord = asRecord(json);
  const code: number | string | null =
    typeof jsonRecord.code === "number" || typeof jsonRecord.code === "string"
      ? jsonRecord.code
      : typeof jsonRecord.code_i32 === "number"
        ? jsonRecord.code_i32
        : null;

  if (
    spec.lane === "public" &&
    (res.status === 412 ||
      res.status === 429 ||
      code === 110001 ||
      code === "110001")
  ) {
    if (ports.rotateDevice)
      await ports
        .rotateDevice(kind, dev.slot ?? 0, "http_rate")
        .catch(() => {});
  }

  return {
    apiId: spec.apiId,
    status: res.status,
    headers: res.headers,
    body: res.body,
    text,
    json,
    code,
    durationMs: Date.now() - t0,
    traceLabel: `${spec.apiId}:${code ?? res.status}`,
  };
}

function publicLaneCookieDefault(
  lane: PublicLane,
  spec: LaneCallSpec,
): PublicLane["deviceCookieMode"] {
  if (spec.cookieMode) return spec.cookieMode;
  if (lane.deviceProfile === "j3" || spec.sign === "j3" || spec.sign === "none")
    return "none";
  return "install_id";
}
