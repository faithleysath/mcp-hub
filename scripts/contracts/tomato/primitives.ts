import { z } from "zod";
import {
  contracts,
  consume,
  decodeFallback,
  decodeSummaries,
  decodeDetails,
  decodeShelf,
  H_SINF_B,
} from "../../../servers/tomato-novel/protocol/contracts";
import type { TomatoId } from "../../../servers/tomato-novel/protocol/catalog-ids";
import type { Variant, Reason } from "../registry";
export {
  H_SINF_A as A,
  H_SINF_C as C,
  H_SSDK as sdk,
} from "../../../servers/tomato-novel/protocol/engine-base";
export const web = "https://fanqienovel.com";
export const o = z.looseObject,
  list = z.array,
  lit = z.literal,
  str = z.string(),
  text = str.min(1),
  n = z.int().nonnegative(),
  bool = z.boolean(),
  dec = str.regex(/^\d{1,24}$/),
  id = z.union([dec, n]),
  book = { book_id: dec },
  item = { item_id: dec },
  page = { offset: dec, count: dec },
  limit = { offset: dec, limit: dec },
  card = o({ book_id: id, book_name: text }),
  csv = str.regex(/^\d{1,24}(,\d{1,24})*$/);
export const zero = z.union([lit(0), lit("0")]);
const runtime = {
  "API-089": consume,
  "API-092": decodeSummaries,
  "API-123": decodeShelf,
  "API-130": decodeDetails,
  "API-157": decodeFallback,
};
type Group =
  "catalog" | "reader" | "community" | "shelf" | "account" | "activity";
type Options = {
  host?: string;
  variant?: string;
  post?: boolean;
  effect?: "write" | "auth";
  reason?: Reason;
  root?: z.ZodRawShape;
  wire?: z.ZodType;
  envelope?: z.ZodType;
  scenario?: Variant["scenario"];
  quirks?: readonly string[];
  status?: boolean;
  receipt?: boolean;
};
export type EndpointSpec = Extract<Variant, { service: "tomato" }> &
  Required<
    Pick<
      Variant,
      | "request"
      | "envelope"
      | "wire"
      | "path"
      | "host"
      | "method"
      | "quirkRefs"
      | "group"
    >
  >;
export function domain(group: Group, lane: "public" | "user" = "public") {
  return (
    id: TomatoId,
    path: string,
    request: z.ZodType,
    data: z.ZodType | null,
    opts: Options = {},
  ): EndpointSpec => {
    const host = opts.host ?? H_SINF_B;
    const code = lane === "public" && !opts.effect ? lit(0) : zero;
    const fields = opts.root ?? (data ? { data } : null);
    if (!fields && !opts.receipt && !opts.wire)
      throw Error(id + " missing success payload");
    return {
      id,
      group,
      service: "tomato",
      lane,
      variant: opts.variant ?? (host === web ? "web" : "app"),
      host,
      path,
      method: opts.post ? "POST" : "GET",
      slots: path
        .split("/")
        .filter((x) => x.startsWith(":"))
        .map((x) => x.slice(1)),
      effect: opts.effect ?? "read",
      request,
      wire:
        opts.wire ?? (opts.status ? o({ ...fields }) : o({ code, ...fields })),
      envelope:
        opts.envelope ??
        (opts.status
          ? o({ status: z.int().min(100).max(599) })
          : o({
              code:
                code === zero
                  ? z.union([z.int(), str.regex(/^-?\d+$/)])
                  : z.int(),
            })),
      quirkRefs: opts.quirks
        ? [...opts.quirks]
        : [lane === "user" ? "TQ-06" : "TQ-01"],
      ...(id === "API-086"
        ? {}
        : { reason: opts.reason ?? "missing_device_context" }),
      ...(opts.scenario
        ? { scenario: opts.scenario }
        : opts.receipt
          ? { scenario: "acknowledged" as const }
          : opts.status
            ? { scenario: "confirmed" as const }
            : {}),
    };
  };
}
export function tier(
  id: keyof typeof contracts,
  group: Group,
  request: z.ZodType,
  quirk: string,
  reason: Reason = "missing_device_context",
): EndpointSpec {
  const c = contracts[id];
  return {
    service: "tomato",
    id,
    group,
    ...c.route,
    variant: c.variant,
    effect: c.effect,
    wire: c.wire,
    decoder: runtime[id],
    envelope: o({
      code:
        id === "API-130" ? z.union([z.int(), str.regex(/^-?\d+$/)]) : z.int(),
    }),
    request,
    quirkRefs: [quirk],
    reason,
  };
}
export const write = {
  effect: "write",
  post: true,
  reason: "unsafe_write",
  quirks: ["TQ-08"],
} as const;
