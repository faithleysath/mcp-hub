import { encodeCursor, decodeCursor } from "../../shared/contracts";
import { z } from "zod";
import { invalid } from "./resolve";
type Page = { offset: number; limit: number };
function result<T>(a: Page, items: T[], more: boolean, total?: number) {
  return {
    ...(total === undefined ? {} : { total }),
    offset: a.offset,
    limit: a.limit,
    items,
    returned: items.length,
    next_offset: more && items.length ? a.offset + items.length : null,
  };
}
export function snapshot<T>(list: T[], a: Page) {
  return result(
    a,
    list.slice(a.offset, a.offset + a.limit),
    a.offset + a.limit < list.length,
    list.length,
  );
}
export async function pages<T>(
  a: Page,
  width: number,
  load: (
    pn: number,
    ps: number,
  ) => Promise<{ items: T[]; total?: number; more?: boolean }>,
) {
  if (a.limit > width) invalid();
  const pn = Math.floor(a.offset / width) + 1;
  let page = await load(pn, width),
    total = page.total;
  const list = page.items.slice(a.offset % width);
  let more = page.more ?? page.items.length === width;
  if (
    list.length < a.limit &&
    more &&
    (total === undefined || pn * width < total)
  ) {
    page = await load(pn + 1, width);
    list.push(...page.items);
    total ??= page.total;
    more = page.more ?? page.items.length === width;
  }
  const items = list.slice(0, a.limit);
  return result(
    a,
    items,
    list.length > a.limit ||
      (page.more ??
        (total === undefined ? more : a.offset + items.length < total)),
    total,
  );
}
export function cursor(context: string) {
  return {
    write: (value: string) => encodeCursor({ context, value }),
    read(token: string) {
      try {
        return decodeCursor(
          token,
          z.strictObject({
            context: z.literal(context),
            value: z.string().min(1).max(4096),
          }),
        ).value;
      } catch {
        invalid();
      }
    },
  };
}
