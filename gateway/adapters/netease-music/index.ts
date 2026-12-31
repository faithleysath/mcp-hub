import { formatZodIssues } from "../../../shared/issues";
import { z } from "zod";
import { createFilesPort } from "../../policy/files";
import { Fault } from "../../../shared/failure";
import { MusicError } from "../../../servers/netease-music/errors";
import type { Call } from "../index";
import type { ToolResponse } from "../../codemode/images";
import { reasons, failureCode, toolFailure } from "../../../shared/failure";
import { accountHint } from "../failures";
import { createLeasePort, type Lease } from "../../policy/leases";
import { tools } from "../../../servers/netease-music/tools";
import { handlers } from "../../../servers/netease-music/tools/handlers";
import type { NeteaseContext } from "../../../servers/netease-music/ports";
import {
  musicCache,
  cleanCache,
} from "../../../servers/netease-music/storage/cache";
import {
  snapshotStore,
  cleanSnapshots,
} from "../../../servers/netease-music/storage/snapshots";
import { account } from "./account";
import type { Env } from "../../env";

export const maintenance = {
  cache: (env: Env) => cleanCache(env.NETEASE_DB),
  snapshots: (env: Env) => cleanSnapshots(env.NETEASE_DB),
  refresh: (env: Env) => account(env).current(AbortSignal.timeout(30000)),
};
const hints = new Map([
  [
    "BAD_AUDIO",
    "请提供有效的单声道或双声道 PCM WAV、MP3 或 AAC 音频（M4A 或 ADTS），文件不超过 8 MiB。",
  ],
  [
    "SHORT_AUDIO",
    "所选片段不足，请减小 offset_sec 或改用更短的 duration_sec，最短 2 秒。",
  ],
  [
    "AUDIO_ENGINE",
    "M4A 或 AAC 请选 unifymatch 识别唱词，识别原曲指纹请先转为 WAV 或 MP3。",
  ],
  [
    "INVALID_MEDIA",
    "请核对文件类型、内容和大小，图片仅支持 JPEG 或 PNG，音频仅支持 MP3。",
  ],
  ["INVALID_ARGUMENTS", "请核对操作、目标编号、确认条件和分支参数。"],
  [
    "CONFIRM_BULK",
    "请先向用户确认批量移除的影响，未获确认不得提交 confirm_bulk。",
  ],
  ["NOT_OWNER", "只能修改本人创建的歌单。"],
  ["NO_CHANGE", "曲目已符合目标状态。"],
  ["SNAPSHOT_CONFLICT", "歌单已变更或快照不可用，请重新读取。"],
  ["INCOMPLETE_PLAYLIST", "上游返回的歌单曲目不完整，请稍后重新读取。"],
  ["GUEST_UNAVAILABLE", "网易云游客会话暂不可用。"],
  ["RISK_REJECTED", "网易云拒绝了本次请求。"],
  ["VERIFICATION_REQUIRED", "网易云要求额外验证。"],
  ["UPSTREAM_UNAVAILABLE", "网易云服务暂不可用。"],
  ["UPSTREAM_REJECTED", "网易云未接受请求。"],
  ["PLAYLIST_CHANGED", "歌单已变化，请从头重新读取。"],
  ["BINDING_CHANGED", "连接已更改，请核实当前账号。"],
  ["VAULT_UNAVAILABLE", "账号服务未就绪。"],
]);
export async function netease(call: Call): Promise<ToolResponse> {
  const { env, tool, signal, id } = call;
  let sent = false;
  let diagnostic: string | undefined;
  let trace: Env["trace"];
  try {
    const def = tools.find((d) => d.name === tool);
    const args = def?.inputSchemaObj.safeParse(
      call.data.params.arguments ?? {},
    );
    if (!def || !args?.success) {
      if (def && args?.error)
        diagnostic = formatZodIssues(def.inputSchemaObj, args.error);
      throw new MusicError("INVALID_ARGUMENTS");
    }
    const a = args.data;
    const playback =
      "view" in a &&
      (a.view === "playback_url" || a.view === "mv_playback_url");
    signal.throwIfAborted();
    trace = env.trace;
    if (!env.NETEASE_DB || !env.DB) throw new MusicError("MAINTENANCE");
    const runtime = account(env);
    const personal =
      playback ||
      !def.annotations.readOnlyHint ||
      [
        "list_library",
        "list_messages",
        "get_account_status",
        "get_listening_history",
        "get_recommendations",
      ].includes(tool) ||
      ("view" in a && a.view === "intelligence") ||
      ("private" in a && a.private);
    const publicRead =
      (tool === "list_library" ||
        (tool === "list_messages" && "view" in a && a.view === "events")) &&
      "uid" in a &&
      a.uid !== undefined;
    const laneStart = Date.now();
    const live = personal && !publicRead ? await runtime.current(signal) : null;
    env.trace?.telemetry?.span(
      live ? "music.cache.user" : "music.cache.anon",
      laneStart,
    );
    const protocol = await runtime.protocol();
    const db = env.NETEASE_DB;
    let lease: Lease | undefined;
    let verified = false;
    async function check() {
      signal.throwIfAborted();
      if (lease) {
        await lease.check();
        if ((await runtime.port.binding()).epoch !== live?.binding_epoch)
          throw new MusicError("BINDING_CHANGED");
      }
    }
    const ctx: NeteaseContext = {
      now: Date.now,
      readBytes: createFilesPort(env, "netease-music", [], signal).readBytes,
      signal,
      anon: protocol.anon,
      publicCache: musicCache(db, { lane: "anon", binding_epoch: 0 }),
      binding: async () => {
        if (live && !verified)
          return {
            ...live.account,
            auth_method: live.account.auth_method ?? null,
            last_refreshed_at: live.last_refreshed_at,
          };
        const row = await env.DB.prepare(
          "SELECT account_id,display_name,auth_method,connected_at,last_verified_at,last_refreshed_at,last_error_code FROM app_accounts WHERE slug='netease-music'",
        ).first<Awaited<ReturnType<NonNullable<NeteaseContext["binding"]>>>>();
        return (
          row ?? {
            account_id: null,
            display_name: null,
            auth_method: null,
            connected_at: null,
            last_verified_at: null,
            last_refreshed_at: null,
            last_error_code: null,
          }
        );
      },
      sessionStatus:
        personal && !publicRead
          ? live
            ? "active"
            : (await runtime.port.status()).session_status
          : "unbound",
      user: live
        ? {
            id: live.account.account_id!,
            checkBinding: check,
            api: protocol.user(live.credentials, async (linked) => {
              await check();
              linked.throwIfAborted();
              sent = true;
            }),
            cache: musicCache(db, {
              lane: "user",
              binding_epoch: live.binding_epoch,
            }),
            snapshots: snapshotStore(db, live.binding_epoch),
            async status(verify) {
              const state = await runtime.state.summary(live.binding_epoch);
              if (verify || !state) {
                verified = true;
                return runtime.verify(live, signal);
              }
              return { vip_type: state.vip_type };
            },
            async withPlaylistLock(run) {
              const lockStart = Date.now();
              const lock = await createLeasePort(env.DB, "netease-music")(
                "playlists",
                45000,
              );
              env.trace?.telemetry?.span(
                lock ? "music.lock.acquired" : "music.lock.busy",
                lockStart,
              );
              if (!lock) throw new MusicError("BUSY");
              lease = lock;
              try {
                await check();
                return await run(
                  AbortSignal.any([
                    signal,
                    AbortSignal.timeout(
                      Math.max(1, lock.deadline - Date.now()),
                    ),
                  ]),
                  async () => {
                    await check();
                    return lock.deadline;
                  },
                );
              } finally {
                await lock.release();
              }
            },
          }
        : null,
    };
    const run = handlers[def.name] as (
      input: typeof a,
      c: NeteaseContext,
    ) => Promise<object>;
    let value;
    try {
      value = await run(a, ctx);
    } catch (e) {
      if (live && e instanceof MusicError && e.code === "AUTH_EXPIRED")
        await runtime.port.invalidate(live);
      throw e;
    }
    const structuredContent = def.output.parse(value);
    if (env.trace?.telemetry)
      env.trace.telemetry.details.music = {
        sent,
        cache_lane: live ? "user" : "anon",
      };
    const headers = {
      "X-MCP-Outcome": "ok",
      "X-MCP-Cache":
        playback ||
        tool === "recognize_track" ||
        tool === "list_messages" ||
        !def.annotations.readOnlyHint
          ? "bypass"
          : structuredContent.freshness.cached
            ? "hit"
            : "miss",
    };
    if (call.internal)
      return Object.assign(new Response(null, { headers }), {
        inline: { structuredContent, images: [] },
      });
    return Response.json(
      {
        jsonrpc: "2.0",
        id,
        result: {
          structuredContent,
          content: [{ type: "text", text: JSON.stringify(structuredContent) }],
        },
      },
      { headers },
    );
  } catch (error) {
    if (trace?.telemetry && error instanceof MusicError) {
      trace.telemetry.details.music = { code: error.code, sent };
      trace.telemetry.stage = "music." + error.code;
      trace.telemetry.code = String(error.upstreamCode ?? error.code);
    }
    const name =
      error instanceof MusicError || error instanceof Fault
        ? error.code
        : error instanceof z.ZodError
          ? "INVALID_RESPONSE"
          : error instanceof Error && error.name === "TimeoutError"
            ? "TIMEOUT"
            : "";
    const status =
      error instanceof MusicError && Number.isSafeInteger(error.upstreamCode)
        ? `（上游码 ${error.upstreamCode}）`
        : "";
    const reason =
      name === "CONNECT"
        ? "connect"
        : name === "AUTH_EXPIRED"
          ? "expired"
          : undefined;
    const code = reason
      ? "TOOL_NOT_ALLOWED"
      : ["SHORT_AUDIO", "BAD_AUDIO", "AUDIO_ENGINE"].includes(name)
        ? "INVALID_ARGUMENTS"
        : failureCode(name);
    const hint = sent
      ? undefined
      : (diagnostic ??
        accountHint("netease-music", reason) ??
        (tool === "recognize_track" && name === "LIMIT_EXCEEDED"
          ? "请先将音频裁剪到 8 MiB 以内。"
          : (hints.get(name) ?? reasons[code])) + status);
    const response: ToolResponse = Response.json(
      {
        jsonrpc: "2.0",
        id,
        result: {
          isError: true,
          content: [
            {
              type: "text",
              text: JSON.stringify(
                toolFailure(code, hint ?? reasons[code], false),
              ),
            },
          ],
        },
      },
      { headers: { "X-MCP-Outcome": "tool_error", "X-MCP-Cache": "bypass" } },
    );
    response.inlineError = {
      code,
      reason,
      ...(sent ? {} : { hint, noWrite: true as const }),
    };
    return response;
  }
}
