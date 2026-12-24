import { Fault } from "./upstream/failure";
export const budget = 48 * 1024 - 256;
function fits(structuredContent: object) {
  return (
    Buffer.byteLength(
      JSON.stringify({
        structuredContent,
        content: [{ type: "text", text: JSON.stringify(structuredContent) }],
      }),
    ) <= budget
  );
}
export function fit(data: Record<string, any>) {
  if (fits(data)) return data;
  const items = data.items;
  if (Array.isArray(items) && typeof data.offset === "number") {
    let low = 1,
      high = items.length - 1,
      best;
    while (low <= high) {
      const returned = Math.floor((low + high) / 2);
      const candidate = {
        ...data,
        items: items.slice(0, returned),
        returned,
        next_offset: data.offset + returned,
        truncated: true,
      };
      if (fits(candidate)) {
        best = candidate;
        low = returned + 1;
      } else high = returned - 1;
    }
    if (best) return best;
  }
  // Only free-form text may shrink. Cursor pages retain every row.
  for (let n = 2048; n >= 1; n >>= 1) {
    const shorten = (s: string) => Array.from(s).slice(0, n).join("");
    const candidate = {
      ...data,
      truncated: true,
      ...(typeof data.description === "string"
        ? { description: shorten(data.description) }
        : {}),
      ...(Array.isArray(items)
        ? {
            items: items.map((item) =>
              typeof item?.text === "string"
                ? { ...item, text: shorten(item.text) }
                : item,
            ),
          }
        : {}),
    };
    if (fits(candidate)) return candidate;
  }
  throw new Fault("Result exceeds the payload budget", "RESULT_TOO_LARGE");
}
