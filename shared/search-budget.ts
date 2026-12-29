export const searchPageBudget = 24 * 1024;
const encoder = new TextEncoder();
export const jsonBytes = (value: unknown) =>
  encoder.encode(JSON.stringify(value)).length;

// Pass the untouched JSON-RPC body. A missing capture cannot be inferred from the page.
export function measureSearchPage(page: unknown, wire?: string | ArrayBuffer) {
  const pageBytes = jsonBytes(page);
  const wireBytes =
    typeof wire === "string"
      ? encoder.encode(wire).length
      : (wire?.byteLength ?? null);
  return { pageBytes, wireBytes, remainingBytes: searchPageBudget - pageBytes };
}
