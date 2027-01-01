import { z } from "zod";
import { TomatoError } from "../errors";
import { asRecord } from "./json";

export const H_SINF_B = "https://api5-normal-sinfonlineb.fqnovel.com";
const decimal = z.string().regex(/^\d{1,24}$/);
const id = z.union([decimal, z.int().nonnegative()]);
const chapter = z.looseObject({
  item_id: id.optional(),
  id: id.optional(),
  title: z.string().optional(),
  item_title: z.string().optional(),
});
const items = z.array(
  z.union([
    chapter.required({ item_id: true }),
    chapter.required({ id: true }),
  ]),
);
const text = z.string();
const summary = z.looseObject({
  item_id: id.optional(),
  summary: text.optional(),
  item_summary: text.optional(),
  abstract: text.optional(),
  content: text.optional(),
});
const entry = z.union([
  text,
  summary.required({ summary: true }),
  summary.required({ item_summary: true }),
  summary.required({ abstract: true }),
  summary.required({ content: true }),
]);
const summaries = z.union([
  z.array(entry),
  z
    .looseRecord(decimal, entry)
    .refine((map) => !Object.hasOwn(map, "summary_item_data"))
    .meta({ not: { required: ["summary_item_data"] } }),
]);
const book = z.looseObject({ book_id: id });
const serialCount = z.union([z.int(), z.string()]).nullish();
const ok = <T extends z.ZodType>(data: T) =>
  z.looseObject({ code: z.literal(0), data });
const app = {
  lane: "public",
  host: H_SINF_B,
  method: "GET",
  sign: "maicy",
  bag: "reading724",
} as const;
type Key = "API-089" | "API-157" | "API-092" | "API-123" | "API-130";
export type ReadContract<K extends Key> = {
  route: {
    apiId: K;
    lane: K extends "API-123" | "API-130" ? "user" : "public";
    host: string;
    path: string;
    method: "GET" | "POST";
    sign: "maicy" | "none";
    bag?: string;
    web?: boolean;
  };
  variant: "app" | "fallback" | "web";
  effect: "read";
  wire: z.ZodType;
};
export const contracts = {
  "API-089": {
    route: {
      ...app,
      apiId: "API-089",
      path: "/reading/bookapi/directory/all_items/v",
    },
    variant: "app",
    effect: "read",
    wire: ok(
      z.looseObject({
        item_data_list: items,
        toc_md5: text.nullish(),
        item_data_list_md5: text.nullish(),
      }),
    ),
  },
  "API-157": {
    route: {
      apiId: "API-157",
      lane: "public",
      host: "https://novel.snssdk.com",
      method: "GET",
      path: "/api/novel/book/directory/list/v1/",
      sign: "maicy",
    },
    variant: "fallback",
    effect: "read",
    wire: ok(
      z.union([
        z.object({ item_list: items }),
        z.object({ item_list: items.optional(), item_data_list: items }),
      ]),
    ),
  },
  "API-092": {
    route: {
      ...app,
      apiId: "API-092",
      path: "/reading/reader/item_summary/mget/v",
    },
    variant: "app",
    effect: "read",
    wire: ok(
      z.union([z.looseObject({ summary_item_data: summaries }), summaries]),
    ),
  },
  "API-123": {
    route: {
      ...app,
      lane: "user",
      apiId: "API-123",
      path: "/reading/bookapi/bookshelf/list/v1/",
      bag: "appRpc",
    },
    variant: "app",
    effect: "read",
    wire: ok(
      z.looseObject({
        book_shelf_info_all: z.array(
          book.extend({
            group_name: text.nullish(),
            serial_count: serialCount,
          }),
        ),
      }),
    ),
  },
  "API-130": {
    route: {
      apiId: "API-130",
      lane: "user",
      host: "https://fanqienovel.com",
      method: "POST",
      path: "/api/bookshelf/multidetail",
      sign: "none",
      web: true,
    },
    variant: "web",
    effect: "read",
    wire: z.looseObject({
      code: z.union([z.literal(0), z.literal("0")]),
      data: z.looseObject({
        detail_list: z.array(
          book.extend({
            serial_count: serialCount,
            book_name: text.nullish(),
            author_name: text.nullish(),
            author: text.nullish(),
            abstract: text.nullish(),
          }),
        ),
      }),
    }),
  },
} as const satisfies { [K in Key]: ReadContract<K> };

export function requireJson(
  r: { status: number; json: unknown },
  trace: string[],
) {
  if (r.status !== 200 || r.json == null)
    throw new TomatoError("REQUEST_FAILED", "Upstream HTTP or JSON failure", {
      trace,
      httpStatus: r.status,
      retryable: true,
    });
  return r.json;
}
function invalid(trace: string[]): never {
  throw new TomatoError("REQUEST_FAILED", "Incompatible upstream shape", {
    trace,
  });
}
export function consume<T extends z.ZodType>(
  schema: T,
  json: unknown,
  trace: string[],
) {
  const code = asRecord(json).code;
  if (typeof code === "number" && Number.isSafeInteger(code) && code !== 0)
    throw new TomatoError(
      code === 110001 ? "RATE_LIMITED" : "REQUEST_FAILED",
      "Upstream rejected request",
      { trace, upstreamCode: code, retryable: code === 110001 },
    );
  const parsed = schema.safeParse(json);
  if (!parsed.success) invalid(trace);
  return parsed.data;
}
export function decodeFallback(json: unknown, trace: string[]) {
  const { data } = consume(contracts["API-157"].wire, json, trace);
  return "item_data_list" in data
    ? (data.item_list ?? data.item_data_list)
    : data.item_list;
}
export function decodeSummaries(json: unknown, ids: string[], trace: string[]) {
  const { data } = consume(contracts["API-092"].wire, json, trace);
  // Only decimal keys can belong to the direct map.
  const rows = (
    !Array.isArray(data) && "summary_item_data" in data
      ? data.summary_item_data
      : data
  ) as z.infer<typeof summaries>;
  const entries = Object.entries<z.infer<typeof entry>>(rows).filter(([key]) =>
    /^\d+$/.test(key),
  );
  if (!Array.isArray(rows) && !entries.length) invalid(trace);
  const requested = new Set(ids),
    seen = new Set<string>();
  const positional =
    Array.isArray(rows) &&
    rows.every((x) => typeof x === "string" || x.item_id === undefined);
  if (positional && rows.length !== ids.length && rows.length) invalid(trace);
  return entries.map(([key, row]) => {
    const explicit = typeof row === "string" ? undefined : row.item_id;
    const item_id = Array.isArray(rows)
      ? positional
        ? ids[Number(key)]
        : String(explicit)
      : key;
    if (
      !item_id ||
      !requested.has(item_id) ||
      seen.has(item_id) ||
      (explicit !== undefined && String(explicit) !== item_id)
    )
      invalid(trace);
    seen.add(item_id);
    return {
      ...asRecord(row),
      item_id,
      summary:
        typeof row === "string"
          ? row
          : (row.summary ?? row.item_summary ?? row.abstract ?? row.content),
    };
  });
}
export function decodeShelf(json: unknown, trace: string[]) {
  const rows = consume(contracts["API-123"].wire, json, trace).data
    .book_shelf_info_all;
  if (new Set(rows.map((row) => String(row.book_id))).size !== rows.length)
    invalid(trace);
  return rows;
}
export function decodeDetails(json: unknown, ids: string[], trace: string[]) {
  const { data } = consume(contracts["API-130"].wire, json, trace);
  const remaining = new Set(ids);
  for (const row of data.detail_list) {
    if (
      !remaining.delete(String(row.book_id)) ||
      ![row.book_name, row.author_name, row.author, row.abstract].some((x) =>
        x?.trim(),
      )
    )
      invalid(trace);
  }
  return data.detail_list;
}
